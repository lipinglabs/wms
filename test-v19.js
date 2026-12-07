'use strict';
/* AI 工程限权 + 领料单格式版本 */
const BASE = process.env.BASE || 'http://127.0.0.1:8119';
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
const pmData = (html) => JSON.parse(/<script type="application\/json" id="pm-data">([\s\S]*?)<\/script>/.exec(html)[1]);
const signCount = (html) => (html.match(/：<span><\/span><\/div>/g) || []).length;

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);

  let d = pmData(await text(await a('/projects')));
  const p1 = d.projects.find((p) => p.id === 1);
  const majorId = p1.majors[0];
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '格式测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  check('取到工程1的专业与队伍', !!majorId && !!teamId, JSON.stringify({ majorId, teamId }));

  /* 入库 → 领料单，供打印测试 */
  const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t${p1.name}\t格式测试料${tag}\tDN15\tGB\t个\t10\tPLAN-FMT-${tag}`].join('\n');
  const fi = new URLSearchParams();
  fi.append('project_id', '1'); fi.append('major_id', String(majorId)); fi.append('arrival_date', '2026-12-06');
  fi.append('text', paste); fi.append('_ft', 'fmt' + Date.now().toString(16));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: fi.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  const rp = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  const si = (/name="pick" value="(\d+)"/.exec(rp) || [])[1];
  const fr = new URLSearchParams();
  fr.append('project_id', '1'); fr.append('team_id', teamId); fr.append('major_id', String(majorId));
  fr.append('pick', si); fr.append('qty_' + si, '1'); fr.append('_ft', 'fmtq' + Date.now().toString(16));
  const reqId = idAfter('/req/', loc(await a('/req/save', { method: 'POST', text: fr.toString() })));
  check('领料单已生成', !!reqId);

  /* v1 打印：4 个签字栏 */
  const p1base = { id: '1', name: p1.name, code: p1.code || '', sort: String(p1.sort), active: '1', req_form: 'v1' };
  await a('/projects/save', { method: 'POST', form: p1base });
  const print1 = await text(await a(`/req/${reqId}/print`));
  check('版本1 为 4 个签字栏', signCount(print1) === 4, signCount(print1));
  check('版本1 无油建签字栏', !print1.includes('油建技术') && !print1.includes('油建材料'));

  /* v2 打印：6 个签字栏，含两个新增 */
  await a('/projects/save', { method: 'POST', form: { ...p1base, req_form: 'v2' } });
  const print2 = await text(await a(`/req/${reqId}/print`));
  check('版本2 为 6 个签字栏', signCount(print2) === 6, signCount(print2));
  check('版本2 含油建技术/材料', print2.includes('油建技术：') && print2.includes('油建材料：'));
  check('打印页面为 A4 横版', print2.includes('size:A4 landscape'));
  const iTech = print2.indexOf('油建技术：');
  const iMat = print2.indexOf('油建材料：');
  const iSend = print2.indexOf('发料：');
  check('版本2 发料签字栏在最后', iTech >= 0 && iMat > iTech && iSend > iMat, `${iTech}/${iMat}/${iSend}`);

  /* 预览 */
  const pv2 = await text(await a('/req-form-preview?v=v2'));
  check('预览版本2 含两个签字栏', pv2.includes('油建技术：') && pv2.includes('油建材料：') && signCount(pv2) === 6);
  const pv1 = await text(await a('/req-form-preview?v=v1'));
  check('预览版本1 仍为 4 栏', signCount(pv1) === 4 && !pv1.includes('油建技术'));
  check('预览是示例数据', pv2.includes('示范工程') && pv2.includes('格式预览'));

  /* 新工程默认版本1 */
  const cname = '格式默认工程' + tag;
  await a('/projects/save', { method: 'POST', form: { name: cname, code: 'FC' + tag, sort: '8', active: '1' } });
  d = pmData(await text(await a('/projects')));
  const pc = d.projects.find((p) => p.name === cname);
  check('新工程默认版本1', pc && pc.req_form === 'v1', pc && pc.req_form);

  /* AI：只能问自己的工程 */
  const bname = '无权工程' + tag;
  await a('/projects/save', { method: 'POST', form: { name: bname, code: 'FB' + tag, sort: '8', active: '1' } });
  const roles = await text(await a('/users'));
  const pickerRole = (/<option value="(\d+)"[^>]*>领料员/.exec(roles) || [])[1];
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'ai' + tag;
  await a('/users/save', { method: 'POST', form: { username: uname, name: 'AI范围' + tag, role_id: pickerRole, password: 'test1234', active: '1', projects: '1' } });
  const pk = client();
  check('领料员登录', (await pk('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  const deny = await (await pk('/api/ai/chat', { method: 'POST', form: { q: `${bname}的库存还有多少` } })).json();
  check('询问未参与工程被拒', deny.ok && /无权查询/.test(deny.answer) && deny.answer.includes(bname), deny.answer);
  const own = await (await pk('/api/ai/chat', { method: 'POST', form: { q: `${p1.name}的库存还有多少` } })).json();
  check('询问自己工程不被拒', own.ok && !/无权查询/.test(own.answer), String(own.answer).slice(0, 80));

  /* 预览权限 */
  const kname = 'fmtkp' + tag;
  await a('/users/save', { method: 'POST', form: { username: kname, name: '格式仓管' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: kname, password: 'test1234' } })).status === 302);
  check('仓管员不能预览格式', (await kp('/req-form-preview?v=v2')).status === 403);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
