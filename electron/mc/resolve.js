'use strict';
/**
 * 版本解析：脚手架要的 loader / api / 插件版本从 maven 元数据里现取现缓存，
 * 取不到（断网、镜像不通）就用内置的一张表兜底。
 *
 * 缓存落在 <userData>/cache/maven/<name>.json，7 天过期。取版本失败绝不让开工失败——
 * 桌面版必须能离线生成工程骨架。
 */
const fs = require('node:fs');
const path = require('node:path');
const { dirs } = require('../core/paths');
const log = require('../core/logger');
const mirrors = require('./mirrors');

const TTL = 7 * 24 * 3600 * 1000;

// 具体地址（含国内镜像）都在 mirrors.js 里，Fabric 只有原站，Forge/NeoForge 走 BMCLAPI

/** 内置兜底：只放常用的几档，够断网时把骨架搭起来。 */
const FALLBACK = {
  fabricLoader: ['0.16.14', '0.16.10', '0.15.11'],
  fabricApi: {
    '1.21.8': '0.128.1+1.21.8',
    '1.21.4': '0.119.2+1.21.4',
    '1.21.1': '0.116.5+1.21.1',
    '1.20.6': '0.100.8+1.20.6',
    '1.20.4': '0.97.3+1.20.4',
    '1.20.1': '0.92.6+1.20.1',
    '1.19.2': '0.92.6+1.19.2',
    '1.18.2': '0.77.0+1.18.2',
    '1.16.5': '0.42.0+1.16',
  },
  yarn: {
    '1.21.8': '1.21.8+build.1',
    '1.21.4': '1.21.4+build.8',
    '1.21.1': '1.21.1+build.3',
    '1.20.6': '1.20.6+build.2',
    '1.20.4': '1.20.4+build.3',
    '1.20.1': '1.20.1+build.10',
    '1.19.2': '1.19.2+build.28',
    '1.18.2': '1.18.2+build.4',
    '1.16.5': '1.16.5+build.10',
  },
  forge: {
    '1.20.1': '1.20.1-47.3.0',
    '1.19.2': '1.19.2-43.3.0',
    '1.18.2': '1.18.2-40.2.0',
    '1.16.5': '1.16.5-36.2.39',
  },
  neoforge: {
    '1.21.8': '21.8.52',
    '1.21.4': '21.4.123',
    '1.21.1': '21.1.209',
    '1.20.6': '20.6.139',
    '1.20.4': '20.4.237',
  },
};

/**
 * Loom 插件版本：跟游戏版本走（新版游戏需要新版 loom 才认识）。
 *
 * 表里存的是「大版本.次版本」，真实发布的是 1.7.4 这种三段号 —— 只写 1.7 会
 * 解析到不存在的插件（`fabric-loom:fabric-loom.gradle.plugin:1.7` 全站 404），
 * 工程直接编不起来。所以三段号优先从 maven 元数据里挑最新稳定版，
 * 取不到时用下面这张实测过的兜底表。
 */
const LOOM = [
  [/^26\./, '1.17'],
  [/^1\.21\.(9|10|11|12)/, '1.11'],
  [/^1\.21\.[5-8]/, '1.10'],
  [/^1\.21\.[2-4]/, '1.9'],
  [/^1\.21(\.|$)/, '1.7'],
  [/^1\.20\.[5-6]/, '1.7'],
  [/^1\.20\.[2-4]/, '1.6'],
  [/^1\.20/, '1.5'],
  [/^1\.19/, '1.0'],
  [/^1\.18/, '0.11'],
  [/^1\.17/, '0.11'],
  [/^1\.16/, '0.10'],
  [/^1\.15/, '0.8'],
  [/^1\.14/, '0.5'],
];

/** 兜底：每个次版本线实测存在的最新稳定版（2026-12 查 fabric maven）。 */
const LOOM_PIN = {
  '1.17': '1.17.21',
  '1.11': '1.11.8',
  '1.10': '1.10.5',
  '1.9': '1.9.2',
  '1.7': '1.7.4',
  '1.6': '1.6.12',
  '1.5': '1.5.8',
  '1.0': '1.0.18',
  '0.11': '0.11.34',
  '0.10': '0.10.66',
  '0.8': '0.8.23',
  '0.5': '0.5.44',
};

/** 游戏版本 → loom 的「大版本.次版本」线。 */
function loomLine(version) {
  for (const [re, v] of LOOM) if (re.test(version)) return v;
  return '1.7';
}

/** 在某条线里挑最新的三段稳定版（排除 alpha / SNAPSHOT）。 */
function pickLoomPatch(versions, line) {
  const re = new RegExp(`^${line.replace(/\./g, '\\.')}\\.\\d+$`);
  const hits = versions.filter((v) => re.test(v));
  if (!hits.length) return '';
  return hits.sort((a, b) => compareVersions(b, a))[0];
}

/** loom 插件版本：先查元数据挑最新的，查不到用兜底表。异步。 */
async function loomVersion(version) {
  const line = loomLine(version);
  const all = await versionsOf('loom');
  const hit = all.length ? pickLoomPatch(all, line) : '';
  return hit || LOOM_PIN[line] || line;
}

/**
 * 修掉老工程里写坏的 loom 版本（只写 `1.7` 这种两段号）。
 *
 * 之前生成的工程都带着这个坑，重开工程的人不会重新脚手架，所以编译前顺手改掉。
 * @returns {Promise<string>} 改了什么（没改返回空串）
 */
async function repairLoomPin(dir) {
  const file = path.join(dir, 'build.gradle');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const m = text.match(/(id\s+'fabric-loom'\s+version\s+')([\w.\-+]+)(')/);
  if (!m || /^\d+\.\d+\.\d+$/.test(m[2])) return '';
  let mc = '';
  try {
    mc = (fs.readFileSync(path.join(dir, 'gradle.properties'), 'utf8').match(/^minecraft_version\s*=\s*(.+)$/m) || [])[1] || '';
  } catch { /* 没有 properties 就用默认线 */ }
  const fixed = await loomVersion(mc.trim() || '1.21.1');
  if (!fixed || fixed === m[2]) return '';
  fs.writeFileSync(file, text.replace(m[0], `${m[1]}${fixed}${m[3]}`), 'utf8');
  log.info(`把 build.gradle 里的 fabric-loom ${m[2]} 改成 ${fixed}（两段号在 maven 上不存在）`);
  return `fabric-loom ${m[2]} → ${fixed}（两段号在 maven 上不存在，已改）`;
}

/** ForgeGradle 大版本：1.20.2 及以前用 5，1.20.3+ 用 6，26.x 用 7。 */
function forgeGradleVersion(version) {
  if (/^26\./.test(version)) return '7.0.0';
  const parts = version.split('.').map(Number);
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  if (minor > 20 || (minor === 20 && patch >= 3)) return '6.0.24';
  return '5.1.77';
}

/** ModDevGradle 版本（NeoForge 用）。 */
function modDevGradleVersion(version) {
  if (/^26\./.test(version)) return '2.0.148';
  return '2.0.107';
}

function cachePath(name) {
  return path.join(dirs.cache(), 'maven', `${name}.json`);
}

function readCache(name) {
  try {
    const j = JSON.parse(fs.readFileSync(cachePath(name), 'utf8'));
    if (Date.now() - j.at < TTL && Array.isArray(j.versions)) return j.versions;
  } catch { /* 没有缓存 */ }
  return null;
}

async function fetchVersions(name) {
  const urls = mirrors.metadataUrls(name);
  if (!urls.length) return null;
  let xml = '';
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`${res.status}`);
      xml = await res.text();
      if (/<version>/.test(xml)) break;
      throw new Error('元数据里没有版本号');
    } catch (err) {
      lastErr = err;
      log.warn(`${name} 的源不通（${mirrors.hostOf(url)}）：`, err.message);
    }
  }
  if (!/<version>/.test(xml)) throw new Error(`${name} 元数据取不到：${lastErr?.message || ''}`);
  const versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);
  if (!versions.length) throw new Error(`${name} 元数据为空`);
  fs.mkdirSync(path.dirname(cachePath(name)), { recursive: true });
  fs.writeFileSync(cachePath(name), JSON.stringify({ at: Date.now(), versions }), 'utf8');
  return versions;
}

/**
 * 取不回来的源，短时间内不再重试。
 *
 * 没网的时候每次 fetch 都要等到超时，而脚手架/选版本会连着问好几次 ——
 * 不记住失败就会一个工程卡十几秒。这里记住"刚才失败了"，十分钟内直接用内置值。
 */
const failedSources = new Map();
const FAIL_MEMO_MS = 10 * 60 * 1000;

async function versionsOf(name) {
  const cached = readCache(name);
  if (cached) return cached;
  const failedAt = failedSources.get(name);
  if (failedAt && Date.now() - failedAt < FAIL_MEMO_MS) return [];
  try {
    return (await fetchVersions(name)) || [];
  } catch (err) {
    failedSources.set(name, Date.now());
    log.warn(`取 ${name} 版本表失败，用内置值：`, err.message);
    return [];
  }
}

/** 在版本表里挑：优先前缀完全匹配，其次取字典序最大的稳定版。 */
function pick(versions, predicate) {
  const hits = versions.filter(predicate).sort((a, b) => compareVersions(b, a));
  return hits[0] || '';
}

function compareVersions(a, b) {
  const norm = (v) => String(v).split(/[.\-+]/).map((x) => (/^\d+$/.test(x) ? Number(x) : 0));
  const pa = norm(a);
  const pb = norm(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return String(a).localeCompare(String(b));
}

async function fabricVersions(mc) {
  const loaders = await versionsOf('fabricLoader');
  const yarns = await versionsOf('yarn');
  const apis = await versionsOf('fabricApi');

  const loader = pick(loaders, (v) => /^\d+\.\d+\.\d+$/.test(v) && !/-/.test(v))
    || FALLBACK.fabricLoader[0];

  const yarn = pick(yarns, (v) => v.startsWith(`${mc}+build.`))
    || FALLBACK.yarn[mc]
    || `${mc}+build.1`;

  // fabric-api 的版本号形如 0.128.1+1.21.8；老版本（1.16）是 0.42.0+1.16
  const api = pick(apis, (v) => v.endsWith(`+${mc}`))
    || pick(apis, (v) => v.includes(`+${mc}`))
    || FALLBACK.fabricApi[mc]
    || '';

  return { loader, yarn, api };
}

async function forgeVersion(mc) {
  const all = await versionsOf('forge');
  const exact = pick(all, (v) => v.startsWith(`${mc}-`));
  return exact || FALLBACK.forge[mc] || `${mc}-`;
}

async function neoforgeVersion(mc) {
  // NeoForge 的版本号是 21.1.x 对应 MC 1.21.1；20.4.x 对应 1.20.4
  const parts = mc.split('.').map(Number);
  const prefix = `${parts[1]}.${parts[2] || 0}.`;
  const all = await versionsOf('neoforge');
  const hit = pick(all, (v) => v.startsWith(prefix));
  return hit || FALLBACK.neoforge[mc] || '';
}

module.exports = {
  fabricVersions,
  forgeVersion,
  neoforgeVersion,
  loomVersion,
  repairLoomPin,
  forgeGradleVersion,
  modDevGradleVersion,
  compareVersions,
  pick,
};
