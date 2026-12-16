'use strict';
/* v28：领料申请导出 N 列空表头；导入读取 M 列「备注」并写入领料单每行备注（打印模板最后一列） */
const { parseXlsx } = require('./app/lib/sheet');
const { buildXlsx } = require('./app/lib/xlsx');
const BASE = process.env.BASE || 'http://127.0.0.1:8128';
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

function upload(buf, pid, tid, mid) {
  const fd = new FormData();
  fd.append('project_id', String(pid)); fd.append('team_id', String(tid)); fd.append('major_id', String(mid));
  fd.append('_ft', 'v28' + Date.now().toString(16));
  fd.append('file', new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'plan.xlsx');
  return fd;
}

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '备注测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';

  /* 备料 */
  const usp = new URLSearchParams();
  usp.append('project_id', '1'); usp.append('major_id', String(majorId));
  usp.append('arrival_date', '2026-12-16');
  usp.append('text', [HEAD, `1\t公司公用\t备注测试料${tag}\tDN50\tGB\t个\t5\tPLAN-NOTE-${tag}`].join('\n'));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: usp.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  check('备料 5 并提交', !!inId);

  /* 1. 导出表头：M=备注，N 为空表头（不再叫备注2） */
  const exRes = await a(`/req/export-plan?project=1&team=${teamId}&major=${majorId}`);
  const exBuf = Buffer.from(await exRes.arrayBuffer());
  const exRows = parseXlsx(exBuf);
  const hdr = exRows[0];
  check('导出表头 M 列仍为备注', hdr[12] === '备注', hdr.join('|'));
  check('N 列为空表头', (hdr[13] === '' || hdr[13] === undefined) && !hdr.join('|').includes('备注2'), JSON.stringify(hdr.slice(11)));

  /* 2. 导入：M 列备注写入行备注，N 列自由内容被忽略 */
  const note = '现场急用' + tag;
  const rows = exRows.slice(1).map((r) => r.slice());
  rows[0][10] = '1';          // 本次领用
  rows[0][12] = note;         // 备注
  rows[0][13] = '不要读这列';  // N 列自由内容
  const cols = [];
  for (let i = 0; i < 14; i++) cols.push({ key: 'c' + i, label: (hdr[i] || ''), width: 16 });
  const impBuf = buildXlsx({ sheetName: '领料申请', columns: cols, rows: rows.map((r) => Object.fromEntries(r.map((v, i) => ['c' + i, v]))) });
  const imp = await a('/req/import-plan', { method: 'POST', body: upload(impBuf, 1, teamId, majorId) });
  const reqId = idAfter('/req/', loc(imp));
  check('带备注导入成功', imp.status === 302 && !!reqId && !loc(imp).includes('err=1'), loc(imp).slice(0, 120));

  /* 3. 领料单详情显示备注 */
  const det = await text(await a('/req/' + reqId));
  check('详情明细有「备注」列', /<thead>[\s\S]*?备注[\s\S]*?<\/thead>/.test(det));
  check('详情显示行备注', det.includes(note));
  check('N 列内容未被写入', !det.includes('不要读这列'));

  /* 4. 打印模板最后一列「备注」显示该备注（v1 默认） */
  const p1 = await text(await a(`/req/${reqId}/print`));
  check('打印模版1 显示行备注', p1.includes(note));
  check('模版1 末列表头为备注', /<th[^>]*>备注<\/th><\/tr><\/thead>/.test(p1), (p1.match(/<thead>[\s\S]*?<\/thead>/) || [''])[0].slice(-120));
  check('PDF 数据包含备注', p1.includes('"备注"') && p1.includes(note));

  /* 5. 预览 v1/v2 示例都有备注列值 */
  const pv1 = await text(await a('/req-form-preview?v=v1'));
  const pv2 = await text(await a('/req-form-preview?v=v2'));
  check('预览模版1 示例含行备注', pv1.includes('焊口用'));
  check('预览模版2 示例含行备注', pv2.includes('焊口用') && /<th[^>]*>备注<\/th><\/tr><\/thead>/.test(pv2));

  /* 6. 旧格式（无备注列）仍可导入，行备注为空 */
  const oldHeader = ['需求计划编号', '物料编码', '物资名称', '规格型号', '单位', '到货日期', '到货数量', '结存', '已申请待出库', '可申请', '本次领用', '系统编号'];
  const oldRow = [rows[0][0], rows[0][1], rows[0][2], rows[0][3], rows[0][4], rows[0][5], rows[0][6], rows[0][7], rows[0][8], rows[0][9], '1', rows[0][11]];
  const oldBuf = buildXlsx({
    sheetName: '领料申请',
    columns: oldHeader.map((h) => ({ key: h, label: h, width: 16 })),
    rows: [Object.fromEntries(oldHeader.map((h, i) => [h, oldRow[i]]))],
  });
  const impOld = await a('/req/import-plan', { method: 'POST', body: upload(oldBuf, 1, teamId, majorId) });
  const reqOld = idAfter('/req/', loc(impOld));
  check('旧格式（无备注列）导入成功', impOld.status === 302 && !!reqOld && !loc(impOld).includes('err=1'), loc(impOld).slice(0, 120));
  const detOld = await text(await a('/req/' + reqOld));
  check('无备注时详情不显示旧备注', !detOld.includes(note));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
