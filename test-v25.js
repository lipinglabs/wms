'use strict';
/* v25：工作台「今日新增 / 今日出库」按制单时间统计，不受到货日期影响，作废不计入 */
const BASE = process.env.BASE || 'http://127.0.0.1:8125';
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
const card = (html, label) => {
  const m = new RegExp('<small>' + label + '</small><b>(-?\\d+)</b>').exec(html);
  return m ? Number(m[1]) : -1;
};
const HEAD = '序号\t工程名称\t物料名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号';
const ymd = (offset) => new Date(Date.now() + offset * 86400000).toLocaleDateString('sv-SE');

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '看板测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';
  const post = (rows, arrival) => {
    const usp = new URLSearchParams();
    usp.append('project_id', '1'); usp.append('major_id', String(majorId));
    usp.append('arrival_date', arrival); usp.append('text', [HEAD, ...rows].join('\n'));
    return a('/in/create', { method: 'POST', text: usp.toString() });
  };
  const dash = async () => text(await a('/'));

  let html = await dash();
  check('初始：今日新增入库单 0', card(html, '今日新增入库单') === 0, String(card(html, '今日新增入库单')));
  check('初始：今日新增领料单 0', card(html, '今日新增领料单') === 0);
  check('初始：今日出库 0', card(html, '今日出库') === 0);

  /* 1. 今天录入、到货日期填昨天：仍应计入今日新增 */
  const nameA = '补录到货' + tag;
  const r1 = await post([`1\t公司公用\t${nameA}\tDN20\tGB\t个\t5\tPLAN-DASH-${tag}`], ymd(-1));
  const in1 = idAfter('/in/', loc(r1));
  html = await dash();
  check('到货日期为昨天也计入今日新增', card(html, '今日新增入库单') === 1, card(html, '今日新增入库单'));
  await a(`/in/${in1}/submit`, { method: 'POST', form: {} });
  html = await dash();
  check('提交后仍为 1', card(html, '今日新增入库单') === 1);

  /* 2. 今天录入、到货日期今天：累加为 2 */
  const r2 = await post([`1\t公司公用\t${nameA}-B\tDN25\tGB\t个\t3\tPLAN-DASH2-${tag}`], ymd(0));
  const in2 = idAfter('/in/', loc(r2));
  html = await dash();
  check('两张单显示 2', card(html, '今日新增入库单') === 2, card(html, '今日新增入库单'));
  await a(`/in/${in2}/submit`, { method: 'POST', form: {} });

  /* 3. 作废一张后不计入 */
  const v = await a(`/in/${in1}/void`, { method: 'POST', form: {} });
  check('作废入库单成功', v.status === 302 && !loc(v).includes('err=1'), loc(v).slice(0, 80));
  html = await dash();
  check('作废后剩 1', card(html, '今日新增入库单') === 1, card(html, '今日新增入库单'));

  /* 4. 领料单按制单日统计 */
  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  const pick = (/name="pick" value="(\d+)"/.exec(reqNew) || [])[1];
  check('有可领库存', !!pick);
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick, ['qty_' + pick]: '1' } });
  const reqId = idAfter('/req/', loc(rs));
  html = await dash();
  check('今日新增领料单 1', card(html, '今日新增领料单') === 1, card(html, '今日新增领料单'));
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });

  /* 5. 出库计入、撤回后不计入 */
  const outPage = await text(await a('/out/' + reqId));
  const line = (/name="pick" value="(\d+)"/.exec(outPage) || [])[1];
  await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: line, ['qty_' + line]: '1' } });
  html = await dash();
  check('今日出库 1', card(html, '今日出库') === 1, card(html, '今日出库'));
  const outList = await text(await a('/out/list'));
  const outId = (/href="\/doc\/(\d+)"/.exec(outList) || [])[1];
  const ret = await a(`/out/${outId}/void`, { method: 'POST', form: {} });
  check('撤回出库成功', ret.status === 302 && !loc(ret).includes('err=1'), loc(ret).slice(0, 80));
  html = await dash();
  check('撤回后今日出库 0', card(html, '今日出库') === 0, card(html, '今日出库'));

  /* 6. 布局契约：品牌区与标题栏必须同高（--head-h），底边才能对齐 */
  const css = await text(await a('/app.css'));
  check('样式表定义统一头部高度', /--head-h:\s*84px/.test(css));
  check('品牌区使用统一头部高度', /\.brand\{[^}]*height:var\(--head-h\)/.test(css));
  check('标题栏使用统一头部高度', /\.topbar\{[^}]*height:var\(--head-h\)/.test(css));
  check('品牌区无分隔线', /\.brand\{[^}]*border-bottom:0/.test(css));
  check('标题栏无分隔线', /\.topbar\{[^}]*border-bottom:0/.test(css));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
