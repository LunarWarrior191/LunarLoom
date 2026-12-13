'use strict';
/**
 * 工程存储。
 *
 * 一个工程 = 一个目录：
 *   project.json     元信息（名字、目标版本、modid、创建时间、状态）
 *   workspace/       模组源码（AI 只在这里写）
 *   transcript.ndjson 对话事件流（一行一个事件，和渲染层收到的是同一份）
 *   uploads/         用户拖进来的参考图/文件
 *   versions/        每次「交付」前打的一版快照（源码 zip）
 *   assets/          导出的整包
 *
 * 索引单独放 projects.json，侧栏列表读它，不用扫目录。
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { dirs } = require('../core/paths');
const log = require('../core/logger');
const { writeZipFile, collectDir } = require('../core/zip');

function uid() {
  return `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function readIndex() {
  try {
    const data = JSON.parse(fs.readFileSync(dirs.projectsIndex(), 'utf8'));
    if (Array.isArray(data.projects)) return data;
  } catch { /* 第一次 */ }
  return { projects: [] };
}

function writeIndex(index) {
  fs.mkdirSync(path.dirname(dirs.projectsIndex()), { recursive: true });
  fs.writeFileSync(dirs.projectsIndex(), JSON.stringify(index, null, 2), 'utf8');
}

function readMeta(id) {
  try {
    return JSON.parse(fs.readFileSync(dirs.projectMeta(id), 'utf8'));
  } catch {
    return null;
  }
}

function writeMeta(id, meta) {
  fs.mkdirSync(dirs.project(id), { recursive: true });
  fs.writeFileSync(dirs.projectMeta(id), JSON.stringify(meta, null, 2), 'utf8');
}

/** 工程列表（新的在前）。 */
function list() {
  const index = readIndex();
  return index.projects
    .map((entry) => {
      const meta = readMeta(entry.id) || {};
      return {
        id: entry.id,
        name: meta.name || entry.name || '未命名',
        loader: meta.meta?.loader || '',
        mc: meta.meta?.mc || '',
        updatedAt: meta.updatedAt || entry.updatedAt || 0,
        createdAt: meta.createdAt || entry.createdAt || 0,
        status: meta.status || 'idle',
        hasJar: !!meta.lastJar,
        title: meta.title || '',
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function create({ name, target, modid, packageName, description, authors }) {
  if (!target || !target.id) throw new Error('建工程需要一个游戏目标（版本 + 加载器）');
  if (!name || !modid) throw new Error('工程名字和 modid 都要有');
  const id = uid();
  const now = Date.now();
  const meta = {
    id,
    name,
    title: name,
    description: description || '',
    authors: authors || ['LunarLoom'],
    target,
    meta: {
      modid,
      loader: target.loader,
      mc: target.version,
      java: target.java,
      pkg: packageName || `com.example.${modid}`,
    },
    createdAt: now,
    updatedAt: now,
    status: 'idle',
    scaffolded: false,
    todos: [],
    goal: '',
    lastBuild: null,
    lastJar: '',
  };
  fs.mkdirSync(dirs.projectWorkspace(id), { recursive: true });
  fs.mkdirSync(dirs.projectUploads(id), { recursive: true });
  fs.mkdirSync(dirs.projectVersions(id), { recursive: true });
  writeMeta(id, meta);
  const index = readIndex();
  index.projects.unshift({ id, name, createdAt: now, updatedAt: now });
  writeIndex(index);
  log.info(`新工程 ${id}：${name}（${target.id}）`);
  return meta;
}

function touch(id, patch = {}) {
  const meta = readMeta(id);
  if (!meta) return null;
  const next = {
    ...meta,
    ...patch,
    meta: { ...meta.meta, ...(patch.meta || {}) },
    updatedAt: Date.now(),
  };
  writeMeta(id, next);
  const index = readIndex();
  const entry = index.projects.find((p) => p.id === id);
  if (entry) {
    entry.updatedAt = next.updatedAt;
    entry.name = next.name;
    writeIndex(index);
  }
  return next;
}

function get(id) {
  const meta = readMeta(id);
  if (!meta) return null;
  return { ...meta, workspace: dirs.projectWorkspace(id) };
}

function remove(id) {
  const index = readIndex();
  index.projects = index.projects.filter((p) => p.id !== id);
  writeIndex(index);
  fs.rmSync(dirs.project(id), { recursive: true, force: true });
  return true;
}

/* ------------------------------------------------------------------ 事件流 */

function appendEvent(id, event) {
  try {
    fs.mkdirSync(dirs.project(id), { recursive: true });
    fs.appendFileSync(dirs.projectTranscript(id), `${JSON.stringify({ ...event, t: event.t || Date.now() })}\n`);
  } catch (err) {
    log.warn('写对话记录失败：', err.message);
  }
}

/** 读回对话（tail 条，用于打开工程时恢复现场）。 */
function readTranscript(id, { tail = 400 } = {}) {
  const file = dirs.projectTranscript(id);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const slice = tail > 0 ? lines.slice(-tail) : lines;
  const events = [];
  for (const line of slice) {
    try { events.push(JSON.parse(line)); } catch { /* 半行 */ }
  }
  return events;
}

function clearTranscript(id) {
  try { fs.rmSync(dirs.projectTranscript(id), { force: true }); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ 版本快照 */

const SNAPSHOT_SKIP = new Set(['build', '.gradle', 'run', 'node_modules', '.git']);

/** 复制一份工作区快照（不打包，恢复时直接拷回来，稳且快）。 */
function copyTree(src, dest, { skip = SNAPSHOT_SKIP } = {}) {
  fs.mkdirSync(dest, { recursive: true });
  let items = [];
  try { items = fs.readdirSync(src, { withFileTypes: true }); } catch { return; }
  for (const item of items) {
    if (skip.has(item.name)) continue;
    const from = path.join(src, item.name);
    const to = path.join(dest, item.name);
    if (item.isDirectory()) copyTree(from, to, { skip });
    else if (item.isFile()) {
      try { fs.copyFileSync(from, to); } catch { /* 单个文件失败不致命 */ }
    }
  }
}

function snapshot(id, label = '') {
  const meta = readMeta(id);
  if (!meta) throw new Error('工程不存在');
  const at = Date.now();
  const name = `${at}-${String(label || 'snapshot').replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 24) || 'snapshot'}`;
  const dir = path.join(dirs.projectVersions(id), name);
  copyTree(dirs.projectWorkspace(id), dir);
  const versions = [...(meta.versions || []), { name, label, at }].slice(-30);
  touch(id, { versions });
  return { name, label, at };
}

function listVersions(id) {
  const meta = readMeta(id);
  if (!meta) return [];
  return (meta.versions || []).map((v) => {
    const dir = path.join(dirs.projectVersions(id), v.name);
    let size = 0;
    try { size = dirSize(dir); } catch { /* ignore */ }
    return { ...v, exists: fs.existsSync(dir), size };
  }).sort((a, b) => b.at - a.at);
}

function dirSize(dir) {
  let total = 0;
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const item of items) {
    const abs = path.join(dir, item.name);
    if (item.isDirectory()) total += dirSize(abs);
    else { try { total += fs.statSync(abs).size; } catch { /* ignore */ } }
  }
  return total;
}

/** 恢复某个快照：先把当前状态存一份「恢复前」，再整体拷回。 */
function restoreVersion(id, name) {
  const src = path.join(dirs.projectVersions(id), name);
  if (!fs.existsSync(src)) throw new Error('这版快照已经不在了');
  snapshot(id, '恢复前');
  const ws = dirs.projectWorkspace(id);
  // 清掉当前源码目录（保留 build，免得刚编好的 jar 被一起删）
  for (const item of fs.readdirSync(ws, { withFileTypes: true })) {
    if (SNAPSHOT_SKIP.has(item.name)) continue;
    fs.rmSync(path.join(ws, item.name), { recursive: true, force: true });
  }
  copyTree(src, ws, { skip: new Set() });
  touch(id, { restoredAt: Date.now() });
  return true;
}

/** 复制一个工程做分支：源码、上传、对话记录一起带走，原工程不动。 */
function branch(id, { name } = {}) {
  const meta = readMeta(id);
  if (!meta) throw new Error('工程不存在');
  const now = Date.now();
  const newId = uid();
  const copy = {
    ...meta,
    id: newId,
    name: name || `${meta.name} 分支`,
    title: name || `${meta.name} 分支`,
    createdAt: now,
    updatedAt: now,
    lastJar: '',
    lastBuild: null,
    versions: [],
    branchedFrom: id,
  };
  fs.mkdirSync(dirs.projectWorkspace(newId), { recursive: true });
  fs.mkdirSync(dirs.projectUploads(newId), { recursive: true });
  fs.mkdirSync(dirs.projectVersions(newId), { recursive: true });
  copyTree(dirs.projectWorkspace(id), dirs.projectWorkspace(newId), { skip: new Set(['.gradle', 'run', 'node_modules', '.git']) });
  copyTree(dirs.projectUploads(id), dirs.projectUploads(newId));
  try {
    fs.copyFileSync(dirs.projectTranscript(id), dirs.projectTranscript(newId));
  } catch { /* 还没有对话记录 */ }
  writeMeta(newId, copy);
  const index = readIndex();
  index.projects.unshift({ id: newId, name: copy.name, createdAt: now, updatedAt: now });
  writeIndex(index);
  log.info(`分支工程 ${newId} ← ${id}`);
  return copy;
}

module.exports = {
  list, create, get, touch, remove, readMeta, writeMeta,
  appendEvent, readTranscript, clearTranscript,
  snapshot, listVersions, restoreVersion, copyTree, branch,
};