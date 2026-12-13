'use strict';
/**
 * 应用数据目录布局。
 *
 * 所有会变的东西都落在 userData 下，程序目录里不写一个字节 —— 这样打包成便携版之后
 * 整个 exe 目录可以只读（放 U 盘、放 Program Files 都能跑）。
 *
 *   <userData>/config.json         用户配置（API、外观、工具链路径）
 *   <userData>/projects/<id>/      每个工程一个目录
 *   <userData>/projects.json       工程索引（侧栏列表的顺序与标题）
 *   <userData>/toolchain/          自动下载的 JDK / Gradle
 *   <userData>/cache/              maven 元数据、版本清单这类可以随时删的缓存
 *   <userData>/logs/               运行日志
 *
 * 目录解析不依赖 Electron：设了 LUNAR_DATA_DIR 就用它（自测、命令行工具用），
 * 否则读 app.getPath('userData')。这样 core/ 以下的模块在纯 node 里也能跑。
 */
const path = require('node:path');
const fs = require('node:fs');

/** 改名前的老目录名。第一次跑新版时把里面的东西搬过来，别让人重填 key。 */
const LEGACY_DIR_NAME = 'AutoMods Desktop';

function root() {
  // 改名前的环境变量也认（老的脚本、老的自测命令照样能跑）
  const env = process.env.LUNAR_DATA_DIR || process.env.AUTOMODS_DATA_DIR;
  if (env) return path.resolve(env);
  // 延迟 require：纯 node 环境里没有 electron 这个内建模块
  const { app } = require('electron');
  return app.getPath('userData');
}

/**
 * 从旧版数据目录搬家（只做一次，失败就算了 —— 大不了重新配）。
 * 只在没有显式指定 LUNAR_DATA_DIR、且新目录还不存在、旧目录存在时触发。
 */
function migrateLegacyRoot() {
  if (process.env.LUNAR_DATA_DIR || process.env.AUTOMODS_DATA_DIR) return null;
  let target;
  let parent;
  try {
    const { app } = require('electron');
    target = app.getPath('userData');
    parent = path.dirname(target);
  } catch {
    return null;
  }
  const legacy = path.join(parent, LEGACY_DIR_NAME);
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return null;
  try {
    fs.cpSync(legacy, target, { recursive: true });
    return { from: legacy, to: target };
  } catch {
    return null;
  }
}

const dirs = {
  root,
  configFile: () => path.join(root(), 'config.json'),
  projectsRoot: () => path.join(root(), 'projects'),
  projectsIndex: () => path.join(root(), 'projects.json'),
  toolchain: () => path.join(root(), 'toolchain'),
  cache: () => path.join(root(), 'cache'),
  logs: () => path.join(root(), 'logs'),
  project: (id) => path.join(root(), 'projects', id),
  projectWorkspace: (id) => path.join(root(), 'projects', id, 'workspace'),
  projectMeta: (id) => path.join(root(), 'projects', id, 'project.json'),
  projectTranscript: (id) => path.join(root(), 'projects', id, 'transcript.ndjson'),
  projectAssets: (id) => path.join(root(), 'projects', id, 'assets'),
  projectVersions: (id) => path.join(root(), 'projects', id, 'versions'),
  projectUploads: (id) => path.join(root(), 'projects', id, 'uploads'),
};

function ensureDirs() {
  for (const dir of [dirs.root(), dirs.projectsRoot(), dirs.toolchain(), dirs.cache(), dirs.logs()]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** 只允许在工程目录里读写的守门员：AI 给的相对路径不能跑出 workspace。 */
function resolveInside(baseDir, relative) {
  const cleaned = String(relative || '').replace(/^[\\/]+/, '');
  const abs = path.resolve(baseDir, cleaned);
  const rel = path.relative(baseDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error(`路径越界：${relative}`);
    err.code = 'ESCAPE';
    throw err;
  }
  return abs;
}

module.exports = { dirs, ensureDirs, resolveInside, migrateLegacyRoot };