'use strict';
/* 登录地识别：按客户端公网 IP 反查城市，供顶栏天气自动显示。
   仅用于天气展示，不参与权限与审计；任何失败都返回 null，绝不影响登录和页面。
   数据源按响应速度与国内准确度排序：PConline（GBK）→ ip9 → ip-api。 */
const CACHE_MS = 24 * 60 * 60 * 1000;
const FAIL_MS = 5 * 60 * 1000;
const MAX = 500;
const cache = new Map(); // ip -> { at, city, region }
const inflight = new Map(); // 同一 IP 并发查询合并，避免登录预热与首屏请求各发一遍

/* 内网、回环、链路本地、IPv6 ULA 一律不查（查了也没有意义） */
function isPrivate(ip) {
  const s = String(ip || '').replace(/^::ffff:/i, '').trim();
  if (!s) return true;
  if (s === '::1' || s === '127.0.0.1' || s === 'localhost') return true;
  if (/^10\./.test(s)) return true;
  if (/^192\.168\./.test(s)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(s)) return true;
  if (/^169\.254\./.test(s)) return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(s)) return true;
  return false;
}

/* 「烟台市」→「烟台」；「北京市」→「北京」；自治州、地区等保持原样 */
function trimCity(s) {
  return String(s || '').trim().replace(/市$/, '');
}

async function timed(ms, fn) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function viaPconline(ip) {
  return timed(2500, async (signal) => {
    const r = await fetch(`https://whois.pconline.com.cn/ipJson.jsp?ip=${encodeURIComponent(ip)}&json=true`, { signal });
    if (!r.ok) return null;
    const txt = new TextDecoder('gbk').decode(await r.arrayBuffer());
    const j = JSON.parse(txt);
    if (j && !j.err && j.city) return { city: j.city, region: j.pro };
    return null;
  });
}

async function viaIp9(ip) {
  return timed(4000, async (signal) => {
    const r = await fetch(`https://ip9.com.cn/get?ip=${encodeURIComponent(ip)}`, { signal });
    if (!r.ok) return null;
    const j = await r.json();
    if (j && j.ret === 200 && j.data && j.data.city) return { city: j.data.city, region: j.data.prov };
    return null;
  });
}

async function viaIpApi(ip) {
  return timed(2500, async (signal) => {
    const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?lang=zh-CN&fields=status,country,regionName,city`, { signal });
    if (!r.ok) return null;
    const j = await r.json();
    if (j && j.status === 'success' && j.country === '中国' && j.city) return { city: j.city, region: j.regionName };
    return null;
  });
}

function prune() {
  if (cache.size <= MAX) return;
  const olds = [...cache.entries()].sort((a, b) => a[1].at - b[1].at);
  while (cache.size > MAX && olds.length) cache.delete(olds.shift()[0]);
}

async function query(key) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit) {
    if (hit.city && now - hit.at < CACHE_MS) return { city: hit.city, region: hit.region };
    if (!hit.city && now - hit.at < FAIL_MS) return null;
  }
  let got = null;
  for (const fn of [viaPconline, viaIp9, viaIpApi]) {
    try {
      got = await fn(key);
    } catch {
      got = null;
    }
    if (got) break;
  }
  if (!got) {
    cache.set(key, { at: now, city: '', region: '' });
    prune();
    return null;
  }
  const rec = { at: now, city: trimCity(got.city), region: String(got.region || '').trim() };
  cache.set(key, rec);
  prune();
  return { city: rec.city, region: rec.region };
}

function lookup(ip) {
  const key = String(ip || '').replace(/^::ffff:/i, '').trim();
  if (isPrivate(key)) return Promise.resolve(null);
  if (inflight.has(key)) return inflight.get(key);
  const p = query(key).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

module.exports = { lookup, isPrivate, trimCity };
