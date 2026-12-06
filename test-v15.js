'use strict';
/* 工程成员：编辑弹窗双列表结构、批量保存、无效账号过滤、清空、权限拦截 */
const BASE = process.env.BASE || 'http://127.0.0.1:8115';
let pass = 0, fail = 0;
const check = (name, ok, extra) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || extra === undefined ? '' : '  -> ' + extra}`); ok ? pass++ : fail++; };

function client() {
  let sid = '';
  return async function req(p, opt = {}) {
    const headers = {};
    if (sid) headers.Cookie = 'sid=' + sid;
    let body;
    if (opt.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'; body = new URLSearchParams(opt.form).toString(); }
    const r = await fetch(BASE + p, { method: opt.method || 'GET', headers, body, redirect: 'manual' });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) { const m = /^sid=([^;]*)/.exec(c); if (m) sid = m[1]; }
    return r;
  };
}
const text = (r) => r.text();
const pmData = (html) => {
  const m = /<script type="application\/json" id="pm-data">([\s\S]*?)<\/script>/.exec(html);
  return m ? JSON.parse(m[1]) : null;
};

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);

  const page1 = await text(await a('/projects'));
  check('工程页有配置弹窗容器', page1.includes('id="pm-mask"') && page1.includes('id="pm-people-in"') && page1.includes('id="pm-majors-in"') && page1.includes('id="pm-teams-in"'));
  check('弹窗含三组左右移动箭头', (page1.match(/data-move="(in|out)"/g) || []).length === 6);
  check('编辑链接带 data-edit（可弹窗）', /href="\/projects\?edit=\d+" data-edit="\d+"/.test(page1));

  /* 造两个账号 */
  const tag = Date.now().toString(36).slice(-4);
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  await a('/users/save', { method: 'POST', form: { username: 'pm_a' + tag, name: '成员甲' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });
  await a('/users/save', { method: 'POST', form: { username: 'pm_b' + tag, name: '成员乙' + tag, role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });

  let d = pmData(await text(await a('/projects')));
  const ua = d.users.find((u) => u.name === '成员甲' + tag);
  const ub = d.users.find((u) => u.name === '成员乙' + tag);
  check('新账号进入人员池', !!ua && !!ub);

  /* 造一个工程 */
  const pname = '成员测试工程' + tag;
  await a('/projects/save', { method: 'POST', form: { name: pname, code: 'PM' + tag, sort: '9', active: '1' } });
  d = pmData(await text(await a('/projects')));
  const pj = d.projects.find((p) => p.name === pname);
  check('新工程创建成功', !!pj && pj.members.length === 0);

  /* 批量加入两人 */
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '9', active: '1', members: ua.id + ',' + ub.id } });
  d = pmData(await text(await a('/projects')));
  let p2 = d.projects.find((p) => p.id === pj.id);
  check('批量加入两人生效', p2.members.length === 2 && p2.members.includes(ua.id) && p2.members.includes(ub.id));

  const listHtml = await text(await a('/projects'));
  check('列表成员数显示 2', new RegExp(pname + '[\\s\\S]{0,600}?<td class="r">2</td>').test(listHtml));

  /* 移出一人 */
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '9', active: '1', members: String(ua.id) } });
  d = pmData(await text(await a('/projects')));
  p2 = d.projects.find((p) => p.id === pj.id);
  check('移出一人后只剩 1', p2.members.length === 1 && p2.members[0] === ua.id);

  /* 无效账号被过滤 */
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '9', active: '1', members: '999999,' + ub.id } });
  d = pmData(await text(await a('/projects')));
  p2 = d.projects.find((p) => p.id === pj.id);
  check('不存在的账号被过滤', p2.members.length === 1 && p2.members[0] === ub.id);

  /* 空名单 = 全部移出 */
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '9', active: '1', members: '' } });
  d = pmData(await text(await a('/projects')));
  p2 = d.projects.find((p) => p.id === pj.id);
  check('空名单清空成员', p2.members.length === 0);

  /* 只改基本信息时不应动成员：先加回一人，再不带 members 保存 */
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '9', active: '1', members: String(ua.id) } });
  await a('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, code: pj.code, sort: '8', active: '1' } });
  d = pmData(await text(await a('/projects')));
  p2 = d.projects.find((p) => p.id === pj.id);
  check('不带成员字段时成员保持不变', p2.members.length === 1 && p2.members[0] === ua.id && p2.sort === 8);

  /* 非管理员不能改 */
  const k = client();
  check('仓管员登录', (await k('/login', { method: 'POST', form: { username: 'pm_a' + tag, password: 'test1234' } })).status === 302);
  check('仓管员打开工程页被拒', (await k('/projects')).status === 403);
  check('仓管员提交成员变更被拒', (await k('/projects/save', { method: 'POST', form: { id: String(pj.id), name: pname, members: '' } })).status === 403);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
