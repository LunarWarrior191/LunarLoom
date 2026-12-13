'use strict';
/**
 * 脚手架公用小工具。
 * 每个模板模块导出一个 plan(ctx) -> [{path, content}]，由 scaffold.js 统一落盘。
 */

/** modid 只能小写字母、数字、下划线，长度 2-64。 */
function sanitizeModId(raw, fallback = 'mymod') {
  let id = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!id || !/^[a-z]/.test(id)) id = fallback;
  if (id.length > 64) id = id.slice(0, 64);
  return id;
}

/** Java 包名：小写、点分、每段合法。 */
function sanitizePackage(raw, modid) {
  const pkg = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '.')
    .replace(/\.+/g, '.')
    .replace(/^\.|\.$/g, '');
  if (!pkg) return `com.example.${modid}`;
  return pkg.split('.').filter(Boolean).map((seg) => (/^[0-9]/.test(seg) ? `_${seg}` : seg)).join('.');
}

/** com.example.mymod -> com/example/mymod */
function packagePath(pkg) {
  return pkg.split('.').join('/');
}

/** MyMagicMod / 中文名 → 合法的 Java 类名。 */
function className(raw, fallback) {
  const ascii = String(raw || '').replace(/[^A-Za-z0-9]+/g, ' ').trim();
  if (!ascii) return fallback;
  const camel = ascii.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(camel) ? camel : `${fallback}`;
}

/** 稳定的 UUID v4（同一工程重复生成时不要变）。 */
function uuidFrom(seed) {
  const crypto = require('node:crypto');
  const h = crypto.createHash('md5').update(String(seed)).digest('hex');
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

/** 语言文件里显示的名字：中文名优先，没有就用 modid。 */
function displayName(ctx) {
  return ctx.name || ctx.modid;
}

module.exports = { sanitizeModId, sanitizePackage, packagePath, className, uuidFrom, displayName };