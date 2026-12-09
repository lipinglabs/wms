'use strict';
/* 物料编码：所有出现「物资名称」的表格在其左侧增加「物料编码」列；
   领料单打印模版2 增加该列，模版1 保持原样 */
const { parseXlsx } = require('./app/lib/sheet');
const BASE = process.env.BASE || 'http://127.0.0.1:8123';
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
const head = (html) => (html.match(/<thead>[\s\S]*?<\/thead>/) || [''])[0];
const hasCodeCol = (html) => {
  const t = head(html);
  const i = t.indexOf('物料编码');
  return i >= 0 && i < t.indexOf('物资名称');
};

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  let teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  if (!teamId) {
    await a('/teams/save', { method: 'POST', form: { name: '编码测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';

  const codeA = 'WD-' + tag;
  const nameA = '编码测试料A' + tag;
  const paste = [
    '序号\t工程名称\t物料编码\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t公司公用\t${codeA}\t${nameA}\tDN25\tGB\t个\t5\tPLAN-CODE-${tag}`,
    `2\t公司公用\t\t编码测试料B${tag}\tDN32\tGB\t个\t3\tPLAN-CODE2-${tag}`,
  ].join('\n');
  const fi = new URLSearchParams();
  fi.append('project_id', '1'); fi.append('major_id', String(majorId));
  fi.append('arrival_date', '2026-12-09'); fi.append('text', paste);
  const r1 = await a('/in/create', { method: 'POST', text: fi.toString() });
  const inId = idAfter('/in/', loc(r1));
  check('导入带物料编码的入库单', r1.status === 302 && !!inId, loc(r1).slice(0, 100));

  /* 入库单详情 */
  const inHtml = await text(await a('/in/' + inId));
  check('入库单详情：编码列在物资名称左侧', hasCodeCol(inHtml), head(inHtml).slice(0, 160));
  check('入库单详情：显示编码值', inHtml.includes(codeA));
  check('空编码不报错（第二行留空）', inHtml.includes('编码测试料B' + tag));

  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });

  /* 入库明细 / 库存 / 领用登记 */
  const itemsHtml = await text(await a('/in/items'));
  check('入库明细：编码列在物资名称左侧', hasCodeCol(itemsHtml));
  check('入库明细：显示编码值', itemsHtml.includes(codeA));
  const stockHtml = await text(await a('/stock'));
  check('库存：编码列在物资名称左侧', hasCodeCol(stockHtml));
  check('库存：显示编码值', stockHtml.includes(codeA));
  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  check('领用登记：编码列在物资名称左侧', hasCodeCol(reqNew));
  check('领用登记：显示编码值', reqNew.includes(codeA));
  const pickId = new RegExp('name="pick" value="(\\d+)"[\\s\\S]{0,600}?' + nameA).exec(reqNew);
  check('能从领用登记定位该物资', !!pickId, pickId ? pickId[1] : 'not found');

  /* 领料单：明细列 + 打印模版 */
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick: pickId[1], ['qty_' + pickId[1]]: '2' } });
  const reqId = idAfter('/req/', loc(rs));
  check('生成领料单', rs.status === 302 && !!reqId, loc(rs).slice(0, 100));
  const reqHtml = await text(await a('/req/' + reqId));
  check('领料单详情：编码列在物资名称左侧', hasCodeCol(reqHtml));
  check('领料单详情：显示编码值', reqHtml.includes(codeA));

  const print1 = await text(await a('/req/' + reqId + '/print'));
  check('打印模版1：无物料编码列', !head(print1).includes('物料编码'), head(print1).slice(0, 160));
  const pv1 = await text(await a('/req-form-preview?v=v1'));
  check('预览模版1：无物料编码列', !head(pv1).includes('物料编码'));
  const pv2 = await text(await a('/req-form-preview?v=v2'));
  check('预览模版2：编码列在物资名称左侧', hasCodeCol(pv2), head(pv2).slice(0, 200));
  check('预览模版2：示例含编码值', pv2.includes('WD-001'));
  check('模版2 的 PDF 数据含编码列', /"物料编码"/.test(pv2) && /"WD-001"/.test(pv2));
  check('模版1 的 PDF 数据不含编码列', !/"物料编码"/.test(pv1));
  const th2 = (head(pv2).match(/<th[\s>]/g) || []).length;
  check('模版2 共 8 列', th2 === 8, String(th2));
  const th1 = (head(print1).match(/<th[\s>]/g) || []).length;
  check('模版1 仍为 7 列', th1 === 7, String(th1));

  /* 出库 / 退料 */
  await a(`/req/${reqId}/submit`, { method: 'POST', form: {} });
  const outPick = await text(await a('/out/' + reqId));
  check('出库页：编码列在物资名称左侧', hasCodeCol(outPick));
  check('出库页：显示编码值', outPick.includes(codeA));
  const outLine = (/name="pick" value="(\d+)"/.exec(outPick) || [])[1];
  const os = await a('/out/save', { method: 'POST', form: { req_id: reqId, pick: outLine, ['qty_' + outLine]: '1' } });
  check('出库成功', os.status === 302 && !loc(os).includes('err=1'), loc(os).slice(0, 100));
  const retPick = await text(await a('/ret/' + reqId));
  check('退料页：编码列在物资名称左侧', hasCodeCol(retPick));
  check('退料页：显示编码值', retPick.includes(codeA));

  const outItems = await text(await a('/out/items'));
  check('出库明细：编码列在物资名称左侧', hasCodeCol(outItems));
  check('出库明细：显示编码值', outItems.includes(codeA));
  const retItems = await text(await a('/ret/items'));
  check('退库明细：编码列在物资名称左侧', hasCodeCol(retItems));

  /* 导出 Excel 与页面列一致 */
  const ex = async (kind) => parseXlsx(Buffer.from(await (await a('/export?kind=' + kind)).arrayBuffer()));
  for (const [kind, label] of [['stock', '库存'], ['in_items', '入库明细'], ['req_items', '领用明细'], ['out', '出库明细'], ['ret', '退库明细']]) {
    const rows = await ex(kind);
    const hh = rows[0] || [];
    const i = hh.indexOf('物料编码');
    check(`导出${label}：编码列在物资名称左侧`, i >= 0 && i < hh.indexOf('物资名称'), hh.join('|'));
  }
  const ex1 = await ex('in_items');
  check('导出入库明细：编码值正确', ex1.slice(1).some((r) => r.includes(codeA)));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
