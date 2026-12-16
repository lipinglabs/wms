'use strict';
/* 管理员在「用户」页查看当前密码用：除 scrypt 哈希外，再存一份可解密的密文（AES-256-GCM）。
   - 哈希仍用于登录校验；本密文只用于展示，不参与任何验证。
   - 密钥优先取环境变量 WMS_PWD_KEY；未设置时用内置默认串派生（换密钥后旧密文解不开，页面显示为不可查看，重设即可）。
   - 数据库文件单独泄露时，密文仍受密钥保护。 */
const crypto = require('node:crypto');

const KEY = crypto.createHash('sha256').update(process.env.WMS_PWD_KEY || 'wms-pwd-vault-2026').digest();
const PREFIX = 'v1:';

function encrypt(plain) {
  const s = String(plain == null ? '' : plain);
  if (!s) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(s, 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return PREFIX + [iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join('.');
}

function decrypt(enc) {
  try {
    const s = String(enc || '');
    if (!s.startsWith(PREFIX)) return '';
    const [ivB, tagB, ctB] = s.slice(PREFIX.length).split('.');
    if (!ivB || !tagB || !ctB) return '';
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB, 'base64'));
    d.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ctB, 'base64')), d.final()]).toString('utf8');
  } catch (e) {
    return '';
  }
}

module.exports = { encrypt, decrypt };
