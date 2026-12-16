'use strict';
/* v29：领用登记页面「本次领用」右侧新增「备注」手填列，写入领料单行备注（同导入 M 列字段） */
const BASE = process.env.BASE || 'http://127.0.0.1:8129';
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
    await a('/teams/save', { method: 'POST', form: { name: '备注页测试班组' + tag, sort: '1', active: '1' } });
    teamId = (/(teams\?edit=(\d+))/.exec(await text(await a('/teams'))) || [])[2];
  }
  const inPage = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inPage) || [])[1] || '1';
  const usp = new URLSearchParams();
  usp.append('project_id', '1'); usp.append('major_id', String(majorId));
  usp.append('arrival_date', '2026-12-16');
  usp.append('text', [HEAD, `1\t公司公用\t领用备注料${tag}\tDN80\tGB\t个\t5\tPLAN-RMK-${tag}`].join('\n'));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: usp.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  check('备料 5 并提交', !!inId);

  const reqNew = await text(await a(`/req/new?project=1&team=${teamId}&major=${majorId}`));
  const ths = (reqNew.match(/<thead>[\s\S]*?<\/thead>/) || [''])[0];
  check('页面表头「本次领用」右侧有「备注」', /本次领用[\s\S]*?备注/.test(ths) && ths.lastIndexOf('备注') > ths.lastIndexOf('本次领用'), ths.slice(-200));
  const pick = (/name="pick" value="(\d+)"/.exec(reqNew) || [])[1];
  check('有可勾选库存行', !!pick);
  const remarkInput = new RegExp(`name="remark_${pick}"[^>]*`).exec(reqNew);
  check('行内有备注输入框', !!remarkInput, remarkInput ? remarkInput[0] : 'missing');
  check('备注输入框有长度限制', /maxlength="200"/.test(remarkInput ? remarkInput[0] : ''));

  /* 填备注保存 */
  const note = '管道焊口用，现场第3区' + tag;
  const rs = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick, ['qty_' + pick]: '2', ['remark_' + pick]: note } });
  const reqId = idAfter('/req/', loc(rs));
  check('带备注保存成功', rs.status === 302 && !!reqId && !loc(rs).includes('err=1'), loc(rs).slice(0, 120));

  const det = await text(await a('/req/' + reqId));
  check('领料单详情显示备注', det.includes(note));
  const p1 = await text(await a(`/req/${reqId}/print`));
  check('打印模版显示该行备注', p1.includes(note));
  check('打印模版：备注在行末最后一列', new RegExp('<td>' + note + '</td></tr>').test(p1), (p1.match(/<td>[^<]*<\/td><\/tr>/) || [''])[0]);

  /* 不填备注也可保存 */
  const rs2 = await a('/req/save', { method: 'POST', form: { project_id: '1', team_id: teamId, major_id: String(majorId), pick, ['qty_' + pick]: '1' } });
  const req2 = idAfter('/req/', loc(rs2));
  check('不填备注仍可保存', rs2.status === 302 && !!req2 && !loc(rs2).includes('err=1'), loc(rs2).slice(0, 120));
  const det2 = await text(await a('/req/' + req2));
  check('空备注不显示旧备注文字', !det2.includes(note));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
