'use strict';
/* v26：出库明细/导出必须排除已撤回（作废）的出库单，避免「撤回后重开」被看成出库两次 */
const { parseXlsx } = require('./app/lib/sheet');
const BASE = process.env.BASE || 'http://127.0.0.1:8126';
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
const rowCount = (html) => Number((/共 (\d+) 行/.exec(html) || [])[1] || 0);

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '明细测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';
  const nameA = '出库明细料' + tag;
  const usp = new URLSearchParams();
  usp.append('project_id', '1'); usp.append('major_id', String(majorId));
  usp.append('arrival_date', '2026-12-12');
  usp.append('text', ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t公司公用\t${nameA}\tDN40\tGB\t个\t5\tPLAN-OUTD-${tag}`].join('\n'));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: usp.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  check('备料：入库 5 并提交', !!inId);

  /* 1. 领料 2 → 出库 2 → 撤回出库 */
  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  const pick = (/name="pick" value="(\d+)"/.exec(reqNew) || [])[1];
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick, ['qty_' + pick]: '2' } });
  const reqId = idAfter('/req/', loc(rs));
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });
  const outPage = await text(await a('/out/' + reqId));
  const line = (/name="pick" value="(\d+)"/.exec(outPage) || [])[1];
  await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: line, ['qty_' + line]: '2' } });
  const outList1 = await text(await a('/out/list'));
  const outId1 = (/href="\/doc\/(\d+)"/.exec(outList1) || [])[1];
  const v = await a(`/out/${outId1}/void`, { method: 'POST', form: {} });
  check('撤回出库成功', v.status === 302 && !loc(v).includes('err=1'), loc(v).slice(0, 80));

  /* 2. 撤回后明细应为 0 行 */
  const items1 = await text(await a('/out/items'));
  check('撤回后出库明细 0 行', rowCount(items1) === 0, 'rows=' + rowCount(items1));
  check('撤回后明细不含该物资', !items1.includes(nameA));
  check('页面说明已注明不含作废单', items1.includes('已撤回（作废）的出库单不计入明细'));
  const ex1 = parseXlsx(Buffer.from(await (await a('/export?kind=out')).arrayBuffer()));
  check('撤回后导出 Excel 无数据行', ex1.length === 1, JSON.stringify(ex1.slice(1)));

  /* 3. 重新出库 2 → 明细只 1 行 */
  const outPage2 = await text(await a('/out/' + reqId));
  const line2 = (/name="pick" value="(\d+)"/.exec(outPage2) || [])[1];
  await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: line2, ['qty_' + line2]: '2' } });
  const items2 = await text(await a('/out/items'));
  check('重新出库后明细 1 行', rowCount(items2) === 1, 'rows=' + rowCount(items2));
  check('明细显示正确数量 2', /<td class="r">2<\/td>/.test(items2) || items2.includes('>2<'), '未找到数量单元格');
  const ex2 = parseXlsx(Buffer.from(await (await a('/export?kind=out')).arrayBuffer()));
  check('导出 Excel 只有 1 行数据', ex2.length === 2, JSON.stringify(ex2));
  check('导出数量列为 2', (ex2[1] || [])[10] === '2', (ex2[1] || []).join('|'));

  /* 4. 出库查询里仍保留作废单（可追溯），但状态为已作废 */
  const outList2 = await text(await a('/out/list'));
  check('出库查询仍可查到作废单', outList2.includes('已作废'));

  /* 5. 退库明细不受影响 */
  const retPage = await text(await a('/ret/' + reqId));
  const rl = (/name="pick" value="(\d+)"/.exec(retPage) || [])[1];
  await a('/ret/save', { method: 'POST', form: { req_id: reqId, pick: rl, ['qty_' + rl]: '1' } });
  const retItems = await text(await a('/ret/items'));
  check('退库明细正常 1 行', rowCount(retItems) === 1, 'rows=' + rowCount(retItems));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
