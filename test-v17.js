'use strict';
/* 库存名称/规格修正：管理员可改、同步单据明细、可批量、空名拒绝、仓管员无权 */
const BASE = process.env.BASE || 'http://127.0.0.1:8117';
let pass = 0, fail = 0;
const check = (name, ok, extra) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || extra === undefined ? '' : '  -> ' + extra}`); ok ? pass++ : fail++; };

function client() {
  let sid = '';
  return async function req(p, opt = {}) {
    const headers = {};
    if (sid) headers.Cookie = 'sid=' + sid;
    let body;
    if (opt.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'; body = new URLSearchParams(opt.form).toString(); }
    else if (opt.text !== undefined) { headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'; body = opt.text; }
    const r = await fetch(BASE + p, { method: opt.method || 'GET', headers, body, redirect: 'manual' });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) { const m = /^sid=([^;]*)/.exec(c); if (m) sid = m[1]; }
    return r;
  };
}
const text = (r) => r.text();
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');
const idAfter = (path, l) => (/(\d+)/.exec(String(l).split(path)[1] || '') || [])[1];

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);

  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) { await a('/teams/save', { method: 'POST', form: { name: '改名测试班组', sort: '1', active: '1' } }); teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2]; }
  const inNew = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inNew) || [])[1] || '1';

  const tag = Date.now().toString(36).slice(-3);
  const badName = '错别字物料' + tag;
  const goodName = '正确物料' + tag;
  const badSpec = 'DN2S' + tag;
  const goodSpec = 'DN25' + tag;

  const makeIn = async (k) => {
    const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
      `1\t公司公用\t${badName}\t${badSpec}\tGB\t个\t10\tPLAN-RN-${k}`].join('\n');
    const fi = new URLSearchParams();
    fi.append('project_id', '1'); fi.append('major_id', majorId); fi.append('arrival_date', '2026-11-28');
    fi.append('text', paste); fi.append('_ft', 'rn' + k + Date.now().toString(16));
    const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: fi.toString() })));
    await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
    return inId;
  };
  const in1 = await makeIn('a');
  await makeIn('b');

  let stock = await text(await a('/stock'));
  check('库存页出现编辑入口', stock.includes('>编辑</a>'));
  const itemIds = [...stock.matchAll(/\/stock\/(\d+)\/outs/g)].map((m) => m[1]);
  check('两个批次都在库存里', itemIds.length >= 2);
  const editId = itemIds[0];

  const editPage = await text(await a('/stock?edit=' + editId));
  check('打开修正面板', editPage.includes('修正物资名称 / 规格') && editPage.includes('name="name"'));

  /* 空名称被拒 */
  const empty = await a('/stock/save', { method: 'POST', form: { id: editId, name: '  ', spec: goodSpec } });
  check('空名称被拒绝', empty.status === 302 && loc(empty).includes('err=1') && loc(empty).includes('不能为空'), loc(empty));

  /* 批量修正两个批次 */
  const saved = await a('/stock/save', { method: 'POST', form: { id: editId, name: goodName, spec: goodSpec, all_same: '1' } });
  check('批量修正成功', saved.status === 302 && loc(saved).includes('已修正 2 个批次'), loc(saved));

  stock = await text(await a('/stock'));
  check('库存显示新名称', stock.includes(goodName) && stock.includes(goodSpec));
  check('库存不再显示旧名称', !stock.includes(badName) && !stock.includes(badSpec));
  check('两个批次都已改名', (stock.match(new RegExp(goodName, 'g')) || []).length >= 2);

  const inDetail = await text(await a('/in/' + in1));
  check('入库单明细同步新名称', inDetail.includes(goodName) && inDetail.includes(goodSpec));
  check('入库单明细不再显示旧名', !inDetail.includes(badName));

  /* 仓管员无权 */
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'rnkp' + Date.now().toString(36).slice(-4);
  await a('/users/save', { method: 'POST', form: { username: uname, name: '改名仓管' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  const kpStock = await text(await kp('/stock'));
  check('仓管员看不到编辑入口', !kpStock.includes('>编辑</a>'));
  check('仓管员提交被拒', (await kp('/stock/save', { method: 'POST', form: { id: editId, name: 'x', spec: 'y' } })).status === 403);

  /* 二级管理员也没有该权限（仅管理员） */
  const secRole = (/<option value="(\d+)"[^>]*>二级管理员/.exec(roles) || [])[1];
  check('存在二级管理员角色', !!secRole);
  const sname = 'rnsec' + Date.now().toString(36).slice(-4);
  await a('/users/save', { method: 'POST', form: { username: sname, name: '改名二级管理员' + tag, role_id: secRole, password: 'test1234', active: '1', projects: '1' } });
  const sc = client();
  check('二级管理员登录', (await sc('/login', { method: 'POST', form: { username: sname, password: 'test1234' } })).status === 302);
  const scStock = await text(await sc('/stock'));
  check('二级管理员看不到编辑入口', !scStock.includes('>编辑</a>'));
  const scSave = await sc('/stock/save', { method: 'POST', form: { id: editId, name: 'x', spec: 'y' } });
  check('二级管理员提交被拒', scSave.status === 302 && loc(scSave).includes('err=1') && loc(scSave).includes('只有管理员'), loc(scSave));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
