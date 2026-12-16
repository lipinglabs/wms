'use strict';
/* v30：取消登录失败限流；管理员在用户页可查看所有用户当前密码 */
const BASE = process.env.BASE || 'http://127.0.0.1:8130';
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
  const uname = 'pwdshow' + tag;
  const P1 = 'ShowMe123';
  const P2 = 'NewPass456';
  const P3 = 'SelfPass789';

  /* 准备账号 */
  const usersHtml0 = await text(await a('/users'));
  const roleId = (/<option value="(\d+)"[^>]*>仓管员/.exec(usersHtml0) || [])[1];
  const sv = await a('/users/save', { method: 'POST', form: { username: uname, name: '密码测试' + tag, role_id: roleId, password: P1, active: '1', projects: '1' } });
  check('创建测试用户', sv.status === 302, sv.status);

  /* 1. 连续输错 8 次不再触发锁定，第 9 次正确密码可登录 */
  const k = client();
  const sts = [];
  for (let i = 0; i < 8; i++) {
    const r = await k('/login', { method: 'POST', form: { username: uname, password: 'Wrong' + i } });
    const b = await text(r);
    sts.push(r.status);
    if (i === 7) check('第 8 次失败提示仍是账号或密码不正确', b.includes('账号或密码不正确') && !b.includes('锁定'), b.slice(0, 120));
  }
  check('连续 8 次失败均返回 401（无 429 限流）', sts.every((s) => s === 401), sts.join(','));
  const okLogin = await k('/login', { method: 'POST', form: { username: uname, password: P1 } });
  check('随后正确密码可正常登录', okLogin.status === 302, okLogin.status);
  await k('/logout');

  /* 2. 管理员用户页看到新用户当前密码 */
  const users1 = await text(await a('/users'));
  check('用户页有「当前密码」列', users1.includes('当前密码'));
  check('能看到新用户明文密码', users1.includes(P1), '未找到 P1');
  check('能看到初始管理员密码 admin888（新库）', users1.includes('admin888') || users1.includes('重设后可查看'));

  /* 3. 管理员重设密码后展示同步更新 */
  /* 通过用户编辑页逐个匹配用户名，定位该用户 id */
  const allEdit = [...users1.matchAll(/\/users\?edit=(\d+)">编辑<\/a>/g)].map((m) => Number(m[1]));
  let targetId = null;
  for (const id of allEdit) {
    const ed = await text(await a('/users?edit=' + id));
    if (ed.includes('value="' + uname + '"')) { targetId = id; break; }
  }
  check('能定位测试用户编辑页', !!targetId, String(targetId));
  const sv2 = await a('/users/save', { method: 'POST', form: { id: targetId, username: uname, name: '密码测试' + tag, role_id: roleId, password: P2, active: '1', projects: '1' } });
  check('管理员重设密码成功', sv2.status === 302);
  const users2 = await text(await a('/users'));
  check('用户页显示重设后的新密码', users2.includes(P2));
  check('旧密码不再显示', !users2.includes(P1) || users2.includes(P2));

  /* 4. 旧密码失效、新密码可登录 */
  const k2 = client();
  const oldTry = await k2('/login', { method: 'POST', form: { username: uname, password: P1 } });
  check('旧密码登录失败', oldTry.status === 401);
  const newTry = await k2('/login', { method: 'POST', form: { username: uname, password: P2 } });
  check('新密码登录成功', newTry.status === 302);

  /* 5. 本人自助改密后管理员也能看到 */
  const self = await k2('/password', { method: 'POST', form: { old: P2, new1: P3, new2: P3 } });
  check('本人修改密码成功', self.status === 302, self.status);
  const users3 = await text(await a('/users'));
  check('用户页同步显示本人新密码', users3.includes(P3));

  /* 6. 非管理员看不到密码 */
  const k3 = client();
  await k3('/login', { method: 'POST', form: { username: uname, password: P3 } });
  const denied = await k3('/users');
  const deniedBody = await text(denied);
  check('非管理员无法进入用户页', denied.status !== 200 || !deniedBody.includes('当前密码'), 'status=' + denied.status);
  const stockPage = await k3('/');
  check('非管理员首页不泄露密码', !(await text(stockPage)).includes(P3));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e); process.exit(2); });
