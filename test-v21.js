'use strict';
/* 单据列表分页 + 日志归档 */
const fs = require('node:fs');
const path = require('node:path');
const BASE = process.env.BASE || 'http://127.0.0.1:8121';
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

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  const inNew = await text(await a('/in/new'));
  const majorId = (/name="major_id"[\s\S]{0,400}?<option value="(\d+)"/.exec(inNew) || [])[1] || '1';

  /* 造 105 张入库单，验证分页 */
  let firstDocNo = '';
  for (let i = 1; i <= 105; i++) {
    const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
      `1\t公司公用\t分页物资${tag}-${i}\tDN${i}\tGB\t个\t1\tPLAN-PG-${tag}-${i}`].join('\n');
    const fi = new URLSearchParams();
    fi.append('project_id', '1'); fi.append('major_id', String(majorId)); fi.append('arrival_date', '2026-12-08');
    fi.append('text', paste); fi.append('_ft', 'pg' + tag + '-' + i);
    const r = await a('/in/create', { method: 'POST', text: fi.toString() });
    if (i === 1) firstDocNo = decodeURIComponent(r.headers.get('location') || '');
  }
  check('105 张单据已生成', firstDocNo.includes('/in/1'));

  const p1 = await text(await a('/in/list?project=1'));
  const n1 = (p1.match(/href="\/in\/\d+">查看<\/a>/g) || []).length;
  check('第 1 页显示 100 条', n1 === 100, n1);
  check('第 1 页有分页信息', p1.includes('第 1 / 2 页') && p1.includes('共 105 条'));
  check('第 1 页不含最早单', !p1.includes('href="/in/1"'));
  check('翻页保留筛选条件', /\/in\/list\?project=1&amp;page=2|\/in\/list\?project=1&page=2/.test(p1), (p1.match(/href="\/in\/list[^"]*page=2[^"]*"/) || [])[0]);

  const p2 = await text(await a('/in/list?project=1&page=2'));
  const n2 = (p2.match(/href="\/in\/\d+">查看<\/a>/g) || []).length;
  check('第 2 页显示剩余 5 条', n2 === 5, n2);
  check('第 2 页含最早单', p2.includes('href="/in/1"'));
  check('第 2 页分页信息正确', p2.includes('第 2 / 2 页'));
  const p9 = await text(await a('/in/list?project=1&page=99'));
  check('超范围页回落到末页', p9.includes('第 2 / 2 页'));

  /* 日志页归档入口 */
  const logs = await text(await a('/logs'));
  check('日志页有在线/归档切换', logs.includes('在线日志（近 3 年）') && logs.includes('历史归档'));
  check('日志页有立即归档与下载', logs.includes('/logs/archive-run') && logs.includes('/logs/archive.csv'));
  const archPage = await text(await a('/logs?arch=1'));
  check('归档页可打开且为空提示', archPage.includes('历史归档') && archPage.includes('还没有历史归档'));

  const csv = await a('/logs/archive.csv');
  const csvText = Buffer.from(await csv.arrayBuffer()).toString('utf8');
  check('归档 CSV 可下载且带表头', csv.status === 200 && csvText.includes('时间') && csvText.includes('详情') && csvText.startsWith('\uFEFF'));

  /* 归档函数单测：独立临时库，不碰服务库 */
  const dir = path.join(__dirname, 'testdata', 'logarch-test');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  process.env.WMS_DATA_DIR = dir;
  const db = require('./app/lib/db');
  db.migrate();
  db.run("INSERT INTO audit_logs(created_at,category,action,action_name,result,username,detail) VALUES('2020-01-01 08:00:00','op','x','旧日志','ok','u1','old')");
  db.run("INSERT INTO audit_logs(created_at,category,action,action_name,result,username,detail) VALUES(?, 'op','y','新日志','ok','u2','new')", new Date().toISOString().slice(0, 19).replace('T', ' '));
  const audit = require('./app/lib/audit');
  const r1 = audit.archiveOldLogs('2023-01-01 00:00:00');
  check('旧日志已搬入归档', r1.moved === 1, JSON.stringify(r1));
  check('在线表只剩新日志', db.one('SELECT COUNT(*) n FROM audit_logs').n === 1);
  check('归档表收到旧日志', db.one("SELECT COUNT(*) n FROM audit_logs_archive WHERE detail='old'").n === 1);
  check('归档统计可查询', audit.summary([], [], 'audit_logs_archive').total === 1);
  const r2 = audit.archiveOldLogs('2023-01-01 00:00:00');
  check('重复归档幂等', r2.moved === 0, JSON.stringify(r2));
  try { db.db.close(); } catch {}
  fs.rmSync(dir, { recursive: true, force: true });

  /* 非管理员无日志权限 */
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'logkp' + tag;
  await a('/users/save', { method: 'POST', form: { username: uname, name: '日志仓管' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  const kp = client();
  check('仓管员登录', (await kp('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  check('非管理员不能看日志', (await kp('/logs')).status === 403);
  check('非管理员不能下载归档', (await kp('/logs/archive.csv')).status === 403);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
