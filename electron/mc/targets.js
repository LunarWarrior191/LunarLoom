'use strict';
/**
 * Minecraft 目标矩阵。
 *
 * 数据跟着程序走（targets.data.json，120 条），不依赖联网：断网时也能选版本、开工。
 * 每条包含 loader / version / family / readiness / java / note 等信息，
 * 上层（选版本界面、脚手架、编译）都从这里取，不再各自硬编码一套。
 */
const fs = require('node:fs');
const path = require('node:path');

let cache = null;

function load() {
  if (cache) return cache;
  const file = path.join(__dirname, 'targets.data.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const targets = (raw.targets || []).filter((t) => t && t.enabled !== false);
  cache = targets.map((t) => ({
    id: t.id,
    loader: t.loader,
    version: t.version,
    family: t.family,
    channel: t.channel || 'stable',
    readiness: t.readiness || 'verified', // verified | resolved | experimental
    checked: !!t.checked,
    standard: !!t.standard,
    java: Number(t.java) || javaForFamily(t.family),
    note: t.note || '',
    reason: t.reason || '',
  }));
  return cache;
}

/** 没有 java 字段时的兜底：按版本区间推。 */
function javaForFamily(family) {
  const v = String(family || '');
  const major = Number(v.split('.')[1] || 0);
  if (/^26\./.test(v)) return 25;
  if (major >= 20 && (v.endsWith('.5') || v.endsWith('.6') || major >= 21)) return 21;
  if (v === '1.20.5' || v === '1.20.6') return 21;
  if (major >= 18) return 17;
  if (major === 17) return 16;
  if (major >= 14) return 8;
  return 8;
}

function list({ loader, family, onlyReady } = {}) {
  return load()
    .filter((t) => (loader ? t.loader === loader : true))
    .filter((t) => (family ? t.family === family : true))
    .filter((t) => (onlyReady ? t.readiness !== 'experimental' : true));
}

function get(id) {
  return load().find((t) => t.id === id) || null;
}

/** 版本分组：新的在前，给选版本界面用。 */
function families() {
  const map = new Map();
  for (const t of load()) {
    if (!map.has(t.family)) map.set(t.family, { family: t.family, java: t.java, loaders: [], readiness: 'verified' });
    const group = map.get(t.family);
    group.loaders.push({ loader: t.loader, id: t.id, readiness: t.readiness, java: t.java, note: t.note });
    if (t.readiness === 'experimental') group.readiness = 'experimental';
    else if (t.readiness === 'resolved' && group.readiness !== 'experimental') group.readiness = 'resolved';
  }
  const order = (f) => {
    const parts = String(f).split('.').map(Number);
    return parts[0] === 26 ? 10000 + parts[1] : parts[0] * 100 + (parts[1] || 0);
  };
  return [...map.values()].sort((a, b) => order(b.family) - order(a.family));
}

/** 基岩版是独立的一支：版本跟游戏走，不需要 java，也不需要编译。 */
const BEDROCK = {
  id: 'bedrock-addon',
  loader: 'bedrock',
  version: '1.21+',
  family: 'bedrock',
  channel: 'stable',
  readiness: 'verified',
  java: 0,
  note: '基岩版附加包 · 直接打 .mcaddon · 不用编译',
};

function allWithBedrock() {
  return [...load(), BEDROCK];
}

const READINESS_LABEL = {
  verified: '已验证',
  resolved: '自动适配',
  experimental: '实验性',
};

module.exports = { list, get, families, load, javaForFamily, BEDROCK, allWithBedrock, READINESS_LABEL };