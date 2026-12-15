'use strict';
/* v27：作废单据（入库作废 / 出库撤回）可由管理员或制单人删除 */
const BASE = process.env.BASE || 'http://127.0.0.1:8127';
let pass = 0, fail = 0;
const check = (name, ok, extra) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || extra === undefined ? '' : '  -> ' + extra}`); ok ? pass++ : fail++; };

function client() {
  let sid = '';
  return async function req(p, opt = {}) {
    const headers = {};
    if (sid) headers.Cookie = 'sid=' + sid;
    let body;
    if (opt.body) body = opt.body;
    else if (opt.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'; body = new URLSearchParams(opt.form).toString(); }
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
const HEAD = '序号\t工程名称\t物料名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号';

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '删单测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const mkUser = async (uname) => {
    await a('/users/save', { method: 'POST', form: { username: uname, name: '删单' + uname, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
    const c = client();
    await c('/login', { method: 'POST', form: { username: uname, password: 'test1234' } });
    return c;
  };
  const U = await mkUser('delu' + tag);
  const K = await mkUser('delk' + tag);
  check('创建两个仓管员账号并登录', true);

  const post = (c, rows) => {
    const usp = new URLSearchParams();
    usp.append('project_id', '1'); usp.append('major_id', String(majorId));
    usp.append('arrival_date', '2026-12-15'); usp.append('text', [HEAD, ...rows].join('\n'));
    return c('/in/create', { method: 'POST', text: usp.toString() });
  };

  /* ===== A. 入库作废单 ===== */
  const nameA = '删单测试料' + tag;
  const r1 = await post(U, [`1\t公司公用\t${nameA}\tDN20\tGB\t个\t5\tPLAN-DEL27-${tag}`]);
  const inU = idAfter('/in/', loc(r1));
  await U(`/in/${inU}/submit`, { method: 'POST', form: {} });
  const v1 = await a(`/in/${inU}/void`, { method: 'POST', form: {} });
  check('管理员作废 U 的入库单', v1.status === 302 && !loc(v1).includes('err=1'), loc(v1).slice(0, 80));
  const listHtml = await text(await a('/in/list'));
  check('入库查询：已作废行有删除按钮（管理员）', listHtml.includes(`/in/${inU}/delete`));
  const detAdmin = await text(await a('/in/' + inU));
  check('入库详情：已作废单有删除按钮', detAdmin.includes(`/in/${inU}/delete`) && detAdmin.includes('已作废的入库单'));

  const kDel = await K(`/in/${inU}/delete`, { method: 'POST', form: {} });
  check('非当事人（仓管）不能删作废入库单', loc(kDel).includes('err=1') && loc(kDel).includes('只有管理员或制单人'), loc(kDel).slice(0, 120));
  check('被拒后单据仍在', (await a('/in/' + inU)).status === 200);

  const uDet = await text(await U('/in/' + inU));
  check('当事人详情页也有删除按钮', uDet.includes(`/in/${inU}/delete`));
  const uDel = await U(`/in/${inU}/delete`, { method: 'POST', form: {} });
  check('当事人可删除自己的作废入库单', uDel.status === 302 && loc(uDel).includes('已删除入库单'), loc(uDel).slice(0, 80));
  check('删除后详情 404', (await a('/in/' + inU)).status === 404);
  check('删除后列表不再出现', !(await text(await a('/in/list'))).includes(`/in/${inU}/delete`));

  /* 管理员删别人的作废单 */
  const inA = idAfter('/in/', loc(await post(a, [`1\t公司公用\t${nameA}-A\tDN25\tGB\t个\t3\tPLAN-DEL28-${tag}`])));
  await a(`/in/${inA}/submit`, { method: 'POST', form: {} });
  await a(`/in/${inA}/void`, { method: 'POST', form: {} });
  const aDel = await a(`/in/${inA}/delete`, { method: 'POST', form: {} });
  check('管理员可删除他人创建的作废入库单', aDel.status === 302 && loc(aDel).includes('已删除入库单'), loc(aDel).slice(0, 80));

  /* 正常已提交单不可删 */
  const inOk = idAfter('/in/', loc(await post(a, [`1\t公司公用\t${nameA}-OK\tDN32\tGB\t个\t6\tPLAN-DEL29-${tag}`])));
  await a(`/in/${inOk}/submit`, { method: 'POST', form: {} });
  const badDel = await a(`/in/${inOk}/delete`, { method: 'POST', form: {} });
  check('已提交入库单仍不可删（提示先作废）', loc(badDel).includes('err=1') && loc(badDel).includes('先作废'), loc(badDel).slice(0, 120));

  /* ===== B. 出库作废单（撤回出库） ===== */
  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  const pick = (/name="pick" value="(\d+)"/.exec(reqNew) || [])[1];
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick, ['qty_' + pick]: '3' } });
  const reqId = idAfter('/req/', loc(rs));
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });
  check('备料：领料单 3 已提交', !!reqId);

  /* U 出库 1 → 出库单 created_by=U；管理员撤回 → void */
  const outPageU = await text(await U('/out/' + reqId));
  const lineU = (/name="pick" value="(\d+)"/.exec(outPageU) || [])[1];
  await U('/out/save', { method: 'POST', form: { req_id: reqId, pick: lineU, ['qty_' + lineU]: '1' } });
  const outList1 = await text(await a('/out/list'));
  const outU = (/class="mini" href="\/doc\/(\d+)"/.exec(outList1) || [])[1] || (/href="\/doc\/(\d+)"/.exec(outList1) || [])[1];
  const voidRes = await a(`/out/${outU}/void`, { method: 'POST', form: {} });
  check('管理员撤回 U 的出库单', voidRes.status === 302 && !loc(voidRes).includes('err=1'), loc(voidRes).slice(0, 80));

  const outList2 = await text(await a('/out/list'));
  check('出库查询：作废单有删除按钮（管理员）', outList2.includes(`/out/${outU}/delete`));
  const outDet = await text(await a('/doc/' + outU));
  check('出库详情：作废单有删除按钮', outDet.includes(`/out/${outU}/delete`));

  const kOut = await K(`/out/${outU}/delete`, { method: 'POST', form: {} });
  check('非当事人不能删作废出库单', loc(kOut).includes('err=1') && loc(kOut).includes('只有管理员或制单人'), loc(kOut).slice(0, 120));
  const uOut = await U(`/out/${outU}/delete`, { method: 'POST', form: {} });
  check('当事人可删除自己的作废出库单', uOut.status === 302 && loc(uOut).includes('已删除出库单'), loc(uOut).slice(0, 80));
  check('删除后出库详情 404', (await a('/doc/' + outU)).status === 404);

  /* 正常出库单不可删 */
  const outPage2 = await text(await a('/out/' + reqId));
  const line2 = (/name="pick" value="(\d+)"/.exec(outPage2) || [])[1];
  await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: line2, ['qty_' + line2]: '1' } });
  const outList3 = await text(await a('/out/list'));
  const outOk = (/href="\/doc\/(\d+)"/.exec(outList3) || [])[1];
  const badOutDel = await a(`/out/${outOk}/delete`, { method: 'POST', form: {} });
  check('正常出库单不可删（提示先撤回）', loc(badOutDel).includes('err=1') && loc(badOutDel).includes('先撤回'), loc(badOutDel).slice(0, 120));
  const outOkList = await text(await a('/out/list'));
  check('正常出库单行不出现删除按钮', !outOkList.includes(`/out/${outOk}/delete`));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
