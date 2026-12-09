'use strict';
/* 入库导入：同一「计划编号 + 物资 + 规格 + 单位」允许拆成多行、允许分批再次导入；
   领料申请 Excel 改用末列「系统编号」（库存批次 id）精确对应，同键多批次不再无法区分 */
const { parseXlsx } = require('./app/lib/sheet');
const { buildXlsx } = require('./app/lib/xlsx');
const BASE = process.env.BASE || 'http://127.0.0.1:8122';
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

const HEAD = '序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号';

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '拆行测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const projHtml = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(projHtml) || [])[1] || '1';

  const name = '拆行物资' + tag;
  const plan = 'PLAN-SPLIT-' + tag;
  const post = (rows, date) => {
    const usp = new URLSearchParams();
    usp.append('project_id', '1');
    usp.append('major_id', String(majorId));
    usp.append('arrival_date', date || '2026-12-09');
    usp.append('text', [HEAD, ...rows].join('\n'));
    return a('/in/create', { method: 'POST', text: usp.toString() });
  };

  /* 1. 同一「计划编号+物资+规格+单位」两行，数量各 1 */
  const r1 = await post([
    `1\t公司公用\t${name}\tDN20\tGB\t个\t1\t${plan}`,
    `2\t公司公用\t${name}\tDN20\tGB\t个\t1\t${plan}`,
  ]);
  const l1 = loc(r1);
  check('同键两行可导入（不再拦截）', r1.status === 302 && /\/in\/\d+/.test(l1) && !l1.includes('err=1'), l1.slice(0, 140));
  const inId = idAfter('/in/', l1);
  const d1 = await text(await a('/in/' + inId));
  check('入库单含 2 行明细', /明细（2 行）/.test(d1), (d1.match(/明细（\d+ 行）/) || [''])[0]);
  check('首次导入不提示重复', !/此前已入库/.test(d1));

  /* 2. 提交后生成 2 个独立库存批次 */
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  const exp = async () => {
    const r = await a(`/req/export-plan?project=1&team=${teamId}&major=${majorId}&q=${encodeURIComponent(name)}`);
    return parseXlsx(Buffer.from(await r.arrayBuffer()));
  };
  const rows2 = await exp();
  check('库存生成 2 个独立批次', rows2.length === 3, JSON.stringify(rows2));
  const ids = rows2.slice(1).map((r) => String(r[11] || ''));
  check('两行系统编号不同', !!ids[0] && !!ids[1] && ids[0] !== ids[1], ids.join(','));
  check('表头含系统编号', rows2[0][11] === '系统编号', rows2[0].join('|'));

  /* 3. 分批再次导入同一键：允许，并提示此前已入库 */
  const r3 = await post([`1\t公司公用\t${name}\tDN20\tGB\t个\t1\t${plan}`], '2026-12-10');
  const l3 = loc(r3);
  check('分批再次导入不拦截', r3.status === 302 && /\/in\/\d+/.test(l3) && !l3.includes('err=1'), l3.slice(0, 140));
  check('提示此前已入库', l3.includes('此前已入库'), l3.slice(0, 200));

  /* 4. 真正的错误仍然拦截 */
  const r4 = await post([`1\t公司公用\t${name}\tDN20\tGB\t个\t0\t${plan}`]);
  const h4 = await text(r4);
  check('数量非法仍拦截', r4.status === 200 && h4.includes('数量必须是大于 0 的数字'));
  const r5 = await post([`1\t不存在的工程\t${name}\tDN20\tGB\t个\t1\t${plan}`]);
  const h5 = await text(r5);
  check('工程名称不一致仍拦截', r5.status === 200 && h5.includes('与本单所选工程'));
  const r6 = await post([`1\t公司公用\t\tDN20\tGB\t个\t1\t${plan}`]);
  const h6 = await text(r6);
  check('物资名称为空仍拦截', r6.status === 200 && h6.includes('物资名称不能为空'));
  check('已不再出现「与文件内前面的行重复」', !h4.includes('与文件内前面的行重复') && !h5.includes('与文件内前面的行重复'));

  /* 5. 领料 Excel：只填第二个批次，并把行序颠倒（模拟用户在 Excel 里排序） */
  const rows7 = await exp();
  const header = rows7[0];
  const recs = rows7.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] || ''])));
  recs[1]['本次领用'] = '1';
  const cols = header.map((h) => ({ key: h, label: h, width: 16 }));
  const buf = buildXlsx({ sheetName: '领料申请', columns: cols, rows: [recs[1], recs[0]] });
  const fd = new FormData();
  fd.append('project_id', '1'); fd.append('team_id', teamId); fd.append('major_id', String(majorId));
  fd.append('_ft', 'sp' + Date.now().toString(16));
  fd.append('file', new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'plan.xlsx');
  const ri = await a('/req/import-plan', { method: 'POST', body: fd });
  const li = loc(ri);
  check('按系统编号精确导入成功', ri.status === 302 && /已按导入数量生成领料申请单/.test(li) && /共 1 项/.test(li), li.slice(0, 160));
  const reqId = idAfter('/req/', li);
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });

  const rows8 = await exp();
  const rowOf = (id) => rows8.slice(1).find((r) => String(r[11]) === String(id)) || [];
  check('占用落在被填的那一行', Number(rowOf(ids[1])[8]) === 1 && Number(rowOf(ids[0])[8]) === 0, JSON.stringify(rows8.slice(1).map((r) => [r[11], r[8]])));

  /* 6. 旧版导出（无系统编号列）遇到同键多条：明确要求重新导出 */
  const oldHeader = header.slice(0, 11);
  const oldRecs = rows8.slice(1).map((r) => Object.fromEntries(oldHeader.map((h, i) => [h, r[i] || ''])));
  oldRecs[0]['本次领用'] = '1';
  const bufOld = buildXlsx({ sheetName: '领料申请', columns: oldHeader.map((h) => ({ key: h, label: h, width: 16 })), rows: oldRecs });
  const fdOld = new FormData();
  fdOld.append('project_id', '1'); fdOld.append('team_id', teamId); fdOld.append('major_id', String(majorId));
  fdOld.append('_ft', 'so' + Date.now().toString(16));
  fdOld.append('file', new Blob([bufOld]), 'plan.xlsx');
  const rOld = await a('/req/import-plan', { method: 'POST', body: fdOld });
  const lOld = loc(rOld);
  check('旧表同键多条时要求重新导出', rOld.status === 302 && lOld.includes('err=1') && lOld.includes('重新导出'), lOld.slice(0, 200));

  /* 7. 超量仍然拦截（按系统编号对应的批次重算可申请） */
  const rows9 = await exp();
  const hdr9 = rows9[0];
  const recs9 = rows9.slice(1).map((r) => Object.fromEntries(hdr9.map((h, i) => [h, r[i] || ''])));
  recs9[0]['本次领用'] = '99';
  const buf9 = buildXlsx({ sheetName: '领料申请', columns: hdr9.map((h) => ({ key: h, label: h, width: 16 })), rows: recs9 });
  const fd9 = new FormData();
  fd9.append('project_id', '1'); fd9.append('team_id', teamId); fd9.append('major_id', String(majorId));
  fd9.append('_ft', 'sq' + Date.now().toString(16));
  fd9.append('file', new Blob([buf9]), 'plan.xlsx');
  const r9 = await a('/req/import-plan', { method: 'POST', body: fd9 });
  const l9 = loc(r9);
  check('超量导入被拒', r9.status === 302 && l9.includes('err=1') && l9.includes('可申请'), l9.slice(0, 160));

  /* 8. 系统编号被改成不存在的值：明确报错 */
  const recs10 = rows9.slice(1).map((r) => Object.fromEntries(hdr9.map((h, i) => [h, r[i] || ''])));
  recs10[0]['系统编号'] = '999999';
  recs10[0]['本次领用'] = '1';
  const buf10 = buildXlsx({ sheetName: '领料申请', columns: hdr9.map((h) => ({ key: h, label: h, width: 16 })), rows: recs10 });
  const fd10 = new FormData();
  fd10.append('project_id', '1'); fd10.append('team_id', teamId); fd10.append('major_id', String(majorId));
  fd10.append('_ft', 'sr' + Date.now().toString(16));
  fd10.append('file', new Blob([buf10]), 'plan.xlsx');
  const r10 = await a('/req/import-plan', { method: 'POST', body: fd10 });
  const l10 = loc(r10);
  check('系统编号无效时提示重新导出', r10.status === 302 && l10.includes('err=1') && l10.includes('重新导出'), l10.slice(0, 200));

  /* 9. 入库登记页说明已更新 */
  const newPage = await text(await a('/in/new'));
  check('入库页说明不再拦截同键行', newPage.includes('可以拆成多行'));

  /* 10. 大数据量导入走单事务：1200 行应一次写完（逐行提交会把事件循环堵死） */
  const big = [];
  for (let i = 0; i < 1200; i++) big.push(`${i + 1}\t公司公用\t批量物资${i}\tDN${i}\tGB\t个\t1\tPLAN-BULK-${tag}-${i}`);
  const tb = Date.now();
  const rb = await post(big);
  const ms = Date.now() - tb;
  const lb = loc(rb);
  check('1200 行导入成功', rb.status === 302 && /\/in\/\d+/.test(lb) && !lb.includes('err=1'), lb.slice(0, 120));
  check('1200 行导入耗时 < 5s', ms < 5000, ms + 'ms');
  const bId = idAfter('/in/', lb);
  const bd = await text(await a('/in/' + bId));
  check('明细 1200 行完整落库', /明细（1200 行）/.test(bd), (bd.match(/明细（\d+ 行）/) || [''])[0]);
  const tb2 = Date.now();
  const sub2 = await a(`/in/${bId}/submit`, { method: 'POST', form: {} });
  check('1200 行提交成功且 < 5s', sub2.status === 302 && Date.now() - tb2 < 5000, (Date.now() - tb2) + 'ms');

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
