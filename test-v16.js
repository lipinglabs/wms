'use strict';
/* 领料单删除：保存状态可删、已提交不可删、领料员仅删自己创建的、仓管员无权 */
const BASE = process.env.BASE || 'http://127.0.0.1:8116';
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
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '删除测试班组', sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inNew = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inNew) || [])[1] || '1';

  const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t公司公用\t删除测试料${Date.now().toString(36).slice(-3)}\tDN25\tGB\t个\t100\tPLAN-DEL-1`].join('\n');
  const fi = new URLSearchParams();
  fi.append('project_id', '1'); fi.append('major_id', majorId); fi.append('arrival_date', '2026-11-28');
  fi.append('text', paste); fi.append('_ft', 'del' + Date.now().toString(16));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: fi.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });

  const mkReq = async (who, tag) => {
    const rp = await text(await who(`/req/new?project=1&team=${teamId}&major=${majorId}`));
    const si = (/<tr><td><input type="checkbox" name="pick" value="(\d+)">([\s\S]*?)<\/tr>/.exec(rp) || [])[1];
    const fr = new URLSearchParams();
    fr.append('project_id', '1'); fr.append('team_id', teamId); fr.append('major_id', majorId);
    fr.append('pick', si); fr.append('qty_' + si, '1');
    fr.append('_ft', tag + Date.now().toString(16));
    return idAfter('/req/', loc(await who('/req/save', { method: 'POST', text: fr.toString() })));
  };

  /* 1. 管理员删除保存中的单 */
  const id1 = await mkReq(a, 'd1');
  const list1 = await text(await a('/req/list'));
  check('列表出现删除按钮', new RegExp('/req/' + id1 + '/delete').test(list1));
  const r1 = await a(`/req/${id1}/delete`, { method: 'POST', form: {} });
  check('删除保存中的单成功', r1.status === 302 && loc(r1).includes('已删除领料单'), loc(r1));
  check('删除后详情 404', (await a(`/req/${id1}`)).status === 404);

  /* 2. 已提交的单不可删除 */
  const id2 = await mkReq(a, 'd2');
  await a(`/req/${id2}/submit`, { method: 'POST', form: {} });
  const r2 = await a(`/req/${id2}/delete`, { method: 'POST', form: {} });
  check('已提交不可删除', r2.status === 302 && /err=1/.test(r2.headers.get('location') || '') && loc(r2).includes('只有保存状态'), loc(r2));
  check('已提交的单仍在', (await a(`/req/${id2}`)).status === 200);

  /* 3. 领料员只能删自己创建的 */
  const roles = await text(await a('/users'));
  const pickerRole = (/<option value="(\d+)"[^>]*>领料员/.exec(roles) || [])[1];
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const tag = Date.now().toString(36).slice(-4);
  await a('/users/save', { method: 'POST', form: { username: 'delpk' + tag, name: '删除领料员' + tag, role_id: pickerRole, password: 'test1234', active: '1', projects: '1' } });
  await a('/users/save', { method: 'POST', form: { username: 'delkp' + tag, name: '删除仓管员' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });

  const id3 = await mkReq(a, 'd3'); // 管理员创建
  const pk = client();
  check('领料员登录', (await pk('/login', { method: 'POST', form: { username: 'delpk' + tag, password: 'test1234' } })).status === 302);
  const r3 = await pk(`/req/${id3}/delete`, { method: 'POST', form: {} });
  check('领料员不能删他人的单', r3.status === 302 && loc(r3).includes('只能删除自己创建的'), loc(r3));
  check('他人的单仍在', (await pk(`/req/${id3}`)).status === 200);

  const id4 = await mkReq(pk, 'd4'); // 领料员自己创建
  const r4 = await pk(`/req/${id4}/delete`, { method: 'POST', form: {} });
  check('领料员可删自己创建的单', r4.status === 302 && loc(r4).includes('已删除领料单'), loc(r4));

  /* 4. 仓管员无删除权限 */
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: 'delkp' + tag, password: 'test1234' } })).status === 302);
  const id5 = await mkReq(a, 'd5');
  check('仓管员删除被拒', (await kp(`/req/${id5}/delete`, { method: 'POST', form: {} })).status === 403);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
