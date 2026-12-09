'use strict';
/* 领料申请 Excel：导出（锁定/验证/筛选）→ 填写 → 一键导入生成草稿 */
const zlib = require('node:zlib');
const { parseXlsx } = require('./app/lib/sheet');
const { buildXlsx } = require('./app/lib/xlsx');
const BASE = process.env.BASE || 'http://127.0.0.1:8120';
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

function zipEntry(buf, suffix) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name.endsWith(suffix)) {
      const lhName = buf.readUInt16LE(off + 26), lhExtra = buf.readUInt16LE(off + 28);
      const raw = buf.subarray(off + 30 + lhName + lhExtra, off + 30 + lhName + lhExtra + csize);
      return (method === 0 ? raw : zlib.inflateRawSync(raw)).toString('utf8');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: 'Excel测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const projHtml = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(projHtml) || [])[1] || '1';

  const nameA = 'Excel领料A' + tag;
  const nameB = 'Excel领料B' + tag;
  const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t公司公用\t${nameA}\tDN10\tGB\t个\t10\tPLAN-XA-${tag}`,
    `2\t公司公用\t${nameB}\tDN12\tGB\t个\t5\tPLAN-XB-${tag}`].join('\n');
  const fi = new URLSearchParams();
  fi.append('project_id', '1'); fi.append('major_id', String(majorId)); fi.append('arrival_date', '2026-12-07');
  fi.append('text', paste); fi.append('_ft', 'xl' + Date.now().toString(16));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: fi.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });

  const page = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  check('页面有导出按钮', page.includes('>导出EXCEL</a>') && page.includes('/req/export-plan?project=1'));
  check('页面有一键导入按钮', page.includes('>一键导入申请</label>') && page.includes('/req/import-plan'));
  check('导出按钮有悬停提示', page.includes('title="用于一键导入领料申请"'));

  /* 导出并按关键字筛选 */
  const r1 = await a(`/req/export-plan?project=1&team=${teamId}&major=${majorId}&q=${encodeURIComponent(nameA)}`);
  check('导出返回 xlsx', r1.status === 200 && /spreadsheetml/.test(r1.headers.get('content-type') || ''));
  const buf1 = Buffer.from(await r1.arrayBuffer());
  const rows1 = parseXlsx(buf1);
  check('表头与页面一致', rows1[0].join('|') === ['需求计划编号', '物料编码', '物资名称', '规格型号', '单位', '到货日期', '到货数量', '结存', '已申请待出库', '可申请', '本次领用', '系统编号', '备注', '备注2'].join('|'), rows1[0].join('|'));
  check('关键字筛选生效', rows1.length === 2 && rows1[1][2] === nameA, JSON.stringify(rows1.slice(1)));
  check('本次领用初始为空', rows1[1][10] === '');

  const sheetXml = zipEntry(buf1, 'xl/worksheets/sheet1.xml');
  const stylesXml = zipEntry(buf1, 'xl/styles.xml');
  check('工作表已保护', /<sheetProtection /.test(sheetXml) && /sheet="1"/.test(sheetXml));
  check('允许筛选与排序', /autoFilter="0"/.test(sheetXml) && /sort="0"/.test(sheetXml));
  check('允许调整行高列宽', /formatColumns="0"/.test(sheetXml) && /formatRows="0"/.test(sheetXml));
  check('仅本次领用与备注列未锁定', /<protection locked="0"\/>/.test(stylesXml) && /<c r="K2" s="3"/.test(sheetXml) && /<c r="M2" s="3"/.test(sheetXml) && /<c r="N2" s="3"/.test(sheetXml) && /<c r="A2" s="2"/.test(sheetXml) && /<c r="L2" s="2"/.test(sheetXml));
  check('有数量上限验证', /<dataValidation /.test(sheetXml) && /AND\(K2&gt;=0,K2&lt;=J2\)/.test(sheetXml));

  /* 构造导入文件：A 领 3 */
  const header = rows1[0];
  const recs = rows1.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] || ''])));
  recs[0]['本次领用'] = '3';
  const cols = header.map((h) => ({ key: h, label: h, width: 16 }));
  const impBuf = buildXlsx({ sheetName: '领料申请', columns: cols, rows: recs });
  const fd = new FormData();
  fd.append('project_id', '1'); fd.append('team_id', teamId); fd.append('major_id', String(majorId));
  fd.append('_ft', 'imp' + Date.now().toString(16));
  fd.append('file', new Blob([impBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'plan.xlsx');
  const ri = await a('/req/import-plan', { method: 'POST', body: fd });
  check('导入成功生成领料单', ri.status === 302 && /已按导入数量生成领料申请单/.test(loc(ri)), loc(ri));
  const reqId = idAfter('/req/', loc(ri));
  const detail = await text(await a('/req/' + reqId));
  check('草稿含导入物资与数量', detail.includes(nameA) && />3</.test(detail));
  check('状态为保存', detail.includes('保存'));

  const sub = await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });
  check('导入后可提交', sub.status === 302 && /提交/.test(loc(sub)), loc(sub));

  /* 超量导入被拒 */
  const recs2 = rows1.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] || ''])));
  recs2[0]['本次领用'] = '999';
  const buf2 = buildXlsx({ sheetName: '领料申请', columns: cols, rows: recs2 });
  const fd2 = new FormData();
  fd2.append('project_id', '1'); fd2.append('team_id', teamId); fd2.append('major_id', String(majorId));
  fd2.append('_ft', 'imp2' + Date.now().toString(16));
  fd2.append('file', new Blob([buf2]), 'plan.xlsx');
  const r2 = await a('/req/import-plan', { method: 'POST', body: fd2 });
  check('超量导入被拒', r2.status === 302 && loc(r2).includes('err=1') && loc(r2).includes('可申请'), loc(r2));

  /* 全空导入被拒 */
  const recs3 = rows1.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] || ''])));
  const buf3 = buildXlsx({ sheetName: '领料申请', columns: cols, rows: recs3 });
  const fd3 = new FormData();
  fd3.append('project_id', '1'); fd3.append('team_id', teamId); fd3.append('major_id', String(majorId));
  fd3.append('_ft', 'imp3' + Date.now().toString(16));
  fd3.append('file', new Blob([buf3]), 'plan.xlsx');
  const r3 = await a('/req/import-plan', { method: 'POST', body: fd3 });
  check('未填数量被拒', r3.status === 302 && loc(r3).includes('没有填写任何'), loc(r3));

  /* 权限：仓管员无 req.create */
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'xlkp' + tag;
  await a('/users/save', { method: 'POST', form: { username: uname, name: 'Excel仓管' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  check('仓管员不能导出', (await kp(`/req/export-plan?project=1&team=${teamId}&major=${majorId}`)).status === 403);
  check('仓管员不能导入', (await kp('/req/import-plan', { method: 'POST', body: new FormData() })).status === 403);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
