'use strict';
/* 工程范围：专业/队伍按工程配置、历史仍可见、二级管理员限所辖工程且可配置范围 */
const BASE = process.env.BASE || 'http://127.0.0.1:8118';
let pass = 0, fail = 0;
const check = (name, ok, extra) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || extra === undefined ? '' : '  -> ' + extra}`); ok ? pass++ : fail++; };

function client() {
  let sid = '';
  return async function req(p, opt = {}) {
    const headers = {};
    if (sid) headers.Cookie = 'sid=' + sid;
    let body;
    if (opt.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'; body = new URLSearchParams(opt.form).toString(); }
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
const pmData = (html) => { const m = /<script type="application\/json" id="pm-data">([\s\S]*?)<\/script>/.exec(html); return m ? JSON.parse(m[1]) : null; };
const optsOf = (html, name) => {
  const m = new RegExp('<select name="' + name + '"[^>]*>([\\s\\S]*?)</select>').exec(html);
  return m ? [...m[1].matchAll(/<option value="(\d+)"/g)].map((x) => x[1]) : [];
};

(async () => {
  const a = client();
  check('管理员登录', (await a('/login', { method: 'POST', form: { username: 'admin', password: 'admin888' } })).status === 302);
  const tag = Date.now().toString(36).slice(-4);
  const projHtml0 = await text(await a('/projects'));
  check('三组都有全选按钮', (projHtml0.match(/data-scope-action="all"/g) || []).length === 3);
  check('三组都有全清按钮', (projHtml0.match(/data-scope-action="none"/g) || []).length === 3);

  /* 先造一个专业、一个队伍（应自动加入现有工程） */
  const majorName = '范围专业' + tag;
  const teamName = '范围队伍' + tag;
  await a('/majors/save', { method: 'POST', form: { name: majorName, sort: '9', active: '1' } });
  await a('/teams/save', { method: 'POST', form: { name: teamName, sort: '9', active: '1' } });

  let d = pmData(await text(await a('/projects')));
  const mx = d.majors.find((m) => m.name === majorName);
  const ty = d.teams.find((t) => t.name === teamName);
  check('新专业/队伍已生成', !!mx && !!ty);
  const p1 = d.projects.find((p) => p.id === 1);
  check('新专业自动加入现有工程', !!p1 && p1.majors.includes(mx.id));
  check('新队伍自动加入现有工程', !!p1 && p1.teams.includes(ty.id));

  /* 新建两个工程，默认拥有全部专业/队伍 */
  const nameA = '范围工程A' + tag;
  const nameB = '范围工程B' + tag;
  await a('/projects/save', { method: 'POST', form: { name: nameA, code: 'RA' + tag, sort: '8', active: '1' } });
  await a('/projects/save', { method: 'POST', form: { name: nameB, code: 'RB' + tag, sort: '8', active: '1' } });
  d = pmData(await text(await a('/projects')));
  let A = d.projects.find((p) => p.name === nameA);
  const B = d.projects.find((p) => p.name === nameB);
  check('新工程 A 创建成功', !!A);
  check('新工程默认全部专业', A.majors.length === d.majors.length, A.majors.length + '/' + d.majors.length);
  check('新工程默认全部队伍', A.teams.length === d.teams.length, A.teams.length + '/' + d.teams.length);

  /* 从 A 移除专业 X */
  const majorsNoX = A.majors.filter((id) => id !== mx.id).join(',');
  await a('/projects/save', { method: 'POST', form: { id: String(A.id), name: A.name, code: A.code, sort: '8', active: '1', majors: majorsNoX, teams: A.teams.join(',') } });
  d = pmData(await text(await a('/projects')));
  A = d.projects.find((p) => p.id === A.id);
  check('移除专业后 A 不再包含 X', !A.majors.includes(mx.id));

  /* 未配置专业：直接提交被拒 */
  const fx = new URLSearchParams({ project_id: String(A.id), major_id: String(mx.id), arrival_date: '2026-12-06', text: 'x', _ft: 'sx' + Date.now().toString(16) });
  const rx = await a('/in/create', { method: 'POST', text: fx.toString() });
  check('未配置专业提交被拒', rx.status === 302 && loc(rx).includes('未配置此专业'), loc(rx));

  /* 从 A 移除队伍 Y，领料提交被拒 */
  const teamsNoY = A.teams.filter((id) => id !== ty.id).join(',');
  await a('/projects/save', { method: 'POST', form: { id: String(A.id), name: A.name, code: A.code, sort: '8', active: '1', majors: A.majors.join(','), teams: teamsNoY } });
  d = pmData(await text(await a('/projects')));
  A = d.projects.find((p) => p.id === A.id);
  check('移除队伍后 A 不再包含 Y', !A.teams.includes(ty.id));
  const allowedMajor = A.majors[0];
  const ft = new URLSearchParams({ project_id: String(A.id), team_id: String(ty.id), major_id: String(allowedMajor), pick: '1', qty_1: '1', _ft: 'st' + Date.now().toString(16) });
  const rt = await a('/req/save', { method: 'POST', text: ft.toString() });
  check('未配置队伍领料被拒', rt.status === 302 && loc(rt).includes('未配置此施工队伍'), loc(rt));

  /* 历史仍可见：工程1 入库一个物资，再把该专业从工程1移除，库存仍应显示 */
  const histMajor = p1.majors[0];
  const itemName = '历史可见物资' + tag;
  const paste = ['序号\t工程名称\t物资名称\t规格型号\t技术要求\t单位\t数量\t需求计划编号',
    `1\t公司公用\t${itemName}\tDN20\tGB\t个\t10\tPLAN-HIS-${tag}`].join('\n');
  const fi = new URLSearchParams();
  fi.append('project_id', '1'); fi.append('major_id', String(histMajor)); fi.append('arrival_date', '2026-12-06');
  fi.append('text', paste); fi.append('_ft', 'hs' + Date.now().toString(16));
  const inId = idAfter('/in/', loc(await a('/in/create', { method: 'POST', text: fi.toString() })));
  await a(`/in/${inId}/submit`, { method: 'POST', form: {} });
  const p1Now = d.projects.find((p) => p.id === 1);
  await a('/projects/save', { method: 'POST', form: { id: '1', name: p1Now.name, code: p1Now.code, sort: String(p1Now.sort), active: '1', majors: p1Now.majors.filter((id) => id !== histMajor).join(','), teams: p1Now.teams.join(',') } });
  const stock = await text(await a('/stock'));
  check('移除专业后历史库存仍可见', stock.includes(itemName));
  const inList = await text(await a('/in/items?project=1'));
  const fm = optsOf(inList, 'major');
  check('筛选仍含历史专业', fm.includes(String(histMajor)), JSON.stringify(fm) + ' / ' + histMajor);

  /* 二级管理员：只看到所辖工程，可配置其范围，不能改工程基本信息 */
  const rolesHtml = await text(await a('/users'));
  const secRole = (/<option value="(\d+)"[^>]*>二级管理员/.exec(rolesHtml) || [])[1];
  const uname = 'scope' + tag;
  await a('/users/save', { method: 'POST', form: { username: uname, name: '范围二级' + tag, role_id: secRole, password: 'test1234', active: '1', projects: String(A.id) } });
  const sec = client();
  check('二级管理员登录', (await sec('/login', { method: 'POST', form: { username: uname, password: 'test1234' } })).status === 302);
  const secProjects = await text(await sec('/projects'));
  check('只看到所辖工程 A', secProjects.includes(nameA) && !secProjects.includes(nameB));
  check('看不到新增工程入口', !secProjects.includes('新增工程'));
  check('二级管理员有专业/队伍全选', (secProjects.match(/data-scope-action="all"/g) || []).length === 2);
  check('二级管理员有专业/队伍全清', (secProjects.match(/data-scope-action="none"/g) || []).length === 2);
  const secInNew = await text(await sec('/in/new'));
  check('新建页只出现所辖工程', optsOf(secInNew, 'project_id').join(',') === String(A.id), optsOf(secInNew, 'project_id').join(','));
  const badScope = await sec('/projects/scope', { method: 'POST', form: { id: String(B.id), majors: '', teams: '' } });
  check('不能配置未分配工程', badScope.status === 302 && loc(badScope).includes('只能配置自己有权限的工程'), loc(badScope));
  const okScope = await sec('/projects/scope', { method: 'POST', form: { id: String(A.id), majors: A.majors.join(','), teams: A.teams.join(',') } });
  check('可配置所辖工程范围', okScope.status === 302 && loc(okScope).includes('已保存工程的专业 / 队伍配置'), loc(okScope));
  check('不能改工程基本信息', (await sec('/projects/save', { method: 'POST', form: { id: String(A.id), name: '改名尝试' } })).status === 403);

  const rolesPage = await text(await a('/roles?edit=' + secRole));
  check('二级管理员无 scope.all', !new RegExp('name="perms" value="scope\\.all" checked').test(rolesPage));
  check('二级管理员有 project.scope', new RegExp('name="perms" value="project\\.scope" checked').test(rolesPage));

  console.log(`\n合计 ${pass + fail} 项：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
