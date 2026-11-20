'use strict';
/* 个人设置：天气城市按账号绑定、默认回退龙口、旧「修改密码」入口跳转、非管理员可用 */
const BASE = process.env.BASE || 'http://127.0.0.1:8114';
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
const loc = (r) => decodeURIComponent(r.headers.get('location') || '');

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);

  const dash = await text(await a('/'));
  check('侧栏出现「个人设置」', dash.includes('href="/settings"') && dash.includes('个人设置'));

  const st = await a('/settings');
  const html = await text(st);
  check('个人设置页可打开', st.status === 200);
  check('含天气城市区块', html.includes('天气城市') && html.includes('action="/settings/city"'));
  check('含修改密码区块', html.includes('修改我的密码') && html.includes('action="/password"'));
  check('默认按登录地自动识别（内网回退龙口）', html.includes('当前生效：自动识别：内网登录，暂用龙口'));
  check('页面说明自动跟随登录地', html.includes('自动显示登录地') && html.includes('留空 = 自动跟随登录地'));

  const old = await a('/password');
  check('旧「/password」入口跳转到个人设置', old.status === 302 && loc(old).includes('/settings'));

  /* 留空保存 = 恢复自动，不依赖外网 */
  const saved = await a('/settings/city', { method: 'POST', form: { city: '' } });
  check('留空保存恢复自动', saved.status === 302 && loc(saved).includes('已改为自动跟随登录地'));
  const reset = await text(await a('/settings'));
  check('恢复自动后仍走登录地', reset.includes('当前生效：自动识别：内网登录'));

  /* 非管理员也能设置自己的天气城市 */
  const roles = await text(await a('/users'));
  const keeperRole = (/<option value="(\d+)"[^>]*>仓管员/.exec(roles) || [])[1];
  const uname = 'wxuser' + Date.now().toString(36).slice(-4);
  await a('/users/save', { method: 'POST', form: { username: uname, name: '天气测试员', role_id: keeperRole, password: 'test1234', active: '1', projects: '1' } });

  const k = client();
  check('仓管员登录', (await k('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  const kst = await k('/settings');
  check('仓管员可打开个人设置', kst.status === 200);
  const kHtml = await text(kst);
  check('仓管员同样默认自动', kHtml.includes('当前生效：自动识别：内网登录'));

  /* 未登录不得访问设置页 */
  const anon = await fetch(BASE + '/settings', { redirect: 'manual' });
  check('未登录访问设置页被拦', anon.status === 302 || anon.status === 401);

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
