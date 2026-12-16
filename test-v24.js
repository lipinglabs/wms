'use strict';
/* v24：入库单删除入口、批量勾选控件、领料申请 Excel 的物料编码与可编辑区 */
const zlib = require('node:zlib');
const { parseXlsx } = require('./app/lib/sheet');
const { buildXlsx } = require('./app/lib/xlsx');
const BASE = process.env.BASE || 'http://127.0.0.1:8124';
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

const HEAD = '序号\t工程名称\t物料编码\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号';

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '删除测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';
  const post = (rows) => {
    const usp = new URLSearchParams();
    usp.append('project_id', '1'); usp.append('major_id', String(majorId));
    usp.append('arrival_date', '2026-12-09'); usp.append('text', [HEAD, ...rows].join('\n'));
    return a('/in/create', { method: 'POST', text: usp.toString() });
  };

  /* 1. 保存中的入库单可以删除 */
  const nameA = '删除测试料' + tag;
  const codeA = 'WD-' + tag;
  const r1 = await post([`1\t公司公用\t${codeA}\t${nameA}\tDN15\tGB\t个\t5\tPLAN-DEL-${tag}`]);
  const inId = idAfter('/in/', loc(r1));
  check('生成保存中的入库单', r1.status === 302 && !!inId, loc(r1).slice(0, 100));
  const detail = await text(await a('/in/' + inId));
  check('详情页有删除按钮', detail.includes(`/in/${inId}/delete`) && detail.includes('保存中的入库单'));
  const listHtml = await text(await a('/in/list'));
  check('列表行有删除按钮', listHtml.includes(`/in/${inId}/delete`));

  /* 2. 别人不能删（有 in.create 但不是制单人） */
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'delkp' + tag;
  await a('/users/save', { method: 'POST', form: { username: uname, name: '删除仓管' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  const kpDel = await kp(`/in/${inId}/delete`, { method: 'POST', form: {} });
  check('非制单人不能删除', loc(kpDel).includes('err=1') && loc(kpDel).includes('只能删除'), loc(kpDel).slice(0, 120));
  check('单据仍存在', (await a('/in/' + inId)).status === 200);

  /* 3. 管理员删除 */
  const del = await a(`/in/${inId}/delete`, { method: 'POST', form: {} });
  check('管理员删除成功', del.status === 302 && /已删除入库单/.test(loc(del)), loc(del));
  check('删除后详情 404', (await a('/in/' + inId)).status === 404);
  check('列表不再出现', !(await text(await a('/in/list'))).includes(nameA));

  /* 4. 已提交的不能删 */
  const r2 = await post([`1\t公司公用\t${codeA}\t${nameA}\tDN15\tGB\t个\t5\tPLAN-DEL2-${tag}`]);
  const inId2 = idAfter('/in/', loc(r2));
  await a(`/in/${inId2}/submit`, { method: 'POST', form: {} });
  const del2 = await a(`/in/${inId2}/delete`, { method: 'POST', form: {} });
  check('已提交不能删（提示先作废）', loc(del2).includes('err=1'), loc(del2).slice(0, 120));

  /* 5. 批量勾选控件 */
  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  check('领用登记有全部勾选/全部取消', reqNew.includes('data-pick-all') && reqNew.includes('data-pick-none'));
  const pickId = (/name="pick" value="(\d+)"/.exec(reqNew) || [])[1];
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick: pickId, ['qty_' + pickId]: '2' } });
  const reqId = idAfter('/req/', loc(rs));
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });
  const outPage = await text(await a('/out/' + reqId));
  check('出库页有全部勾选/全部取消', outPage.includes('data-pick-all') && outPage.includes('data-pick-none'));
  const outLine = (/name="pick" value="(\d+)"/.exec(outPage) || [])[1];
  await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: outLine, ['qty_' + outLine]: '1' } });
  const retPage = await text(await a('/ret/' + reqId));
  check('退料页有全部勾选/全部取消', retPage.includes('data-pick-all') && retPage.includes('data-pick-none'));
  const appJs = await text(await a('/app.js'));
  check('批量勾选脚本已加载', appJs.includes('data-pick-all') && appJs.includes('indeterminate'));

  /* 6. 领料申请 Excel：物料编码 + 可编辑区 + 验证列 */
  const ex = await a(`/req/export-plan?project=1&team=${teamId}&major=${majorId}`);
  const buf = Buffer.from(await ex.arrayBuffer());
  const rows = parseXlsx(buf);
  const hdr = rows[0];
  check('导出表头含物料编码且在物资名称左侧', hdr[1] === '物料编码' && hdr[2] === '物资名称', hdr.join('|'));
  check('导出含备注列在系统编号右侧，N 列为空表头', hdr[11] === '系统编号' && hdr[12] === '备注' && (hdr[13] === '' || hdr[13] === undefined), hdr.join('|'));
  check('物料编码有值', (rows[1] || [])[1] === codeA, (rows[1] || []).join('|'));
  const sheetXml = zipEntry(buf, 'xl/worksheets/sheet1.xml');
  check('本次领用与备注列可编辑', /<c r="K2" s="3"/.test(sheetXml) && /<c r="M2" s="3"/.test(sheetXml) && /<c r="N2" s="3"/.test(sheetXml));
  check('系统编号列保持锁定', /<c r="L2" s="2"/.test(sheetXml) && /<c r="A2" s="2"/.test(sheetXml));
  check('系统编号右侧整片列默认未锁定', /<col min="15" max="16384"[^>]*style="3"[^>]*\/>/.test(sheetXml), (sheetXml.match(/<col min="1[3-9]"[^>]*\/>/) || [''])[0]);
  check('数量验证落在 K 列', /AND\(K2&gt;=0,K2&lt;=J2\)/.test(sheetXml));

  /* 7. 导入：右侧备注列自由填写不影响导入 */
  const recs = rows.slice(1).map((r) => Object.fromEntries(hdr.map((h, i) => [h || 'col' + i, r[i] || ''])));
  recs[0]['本次领用'] = '1';
  recs[0]['备注'] = '现场急用，备注随便写';
  recs[0]['col13'] = '123';
  const cols = hdr.map((h, i) => ({ key: h || 'col' + i, label: h || '', width: 16 }));
  const impBuf = buildXlsx({ sheetName: '领料申请', columns: cols, rows: recs });
  const fd = new FormData();
  fd.append('project_id', '1'); fd.append('team_id', teamId); fd.append('major_id', String(majorId));
  fd.append('_ft', 'v24' + Date.now().toString(16));
  fd.append('file', new Blob([impBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'plan.xlsx');
  const ri = await a('/req/import-plan', { method: 'POST', body: fd });
  check('备注列读取且 N 列自由内容不影响导入', ri.status === 302 && /共 1 项/.test(loc(ri)), loc(ri).slice(0, 140));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
