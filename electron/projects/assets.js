'use strict';
/**
 * 资产面板的数据源。
 *
 * 网站上右侧那栏「本项目产物」按类别摆：模组本体 / 贴图 / 模型 / 代码 / 配方 / 语言……
 * 桌面版同样从工程目录实时扫出来，不额外维护索引（文件就是真相）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { dirs } = require('../core/paths');
const { writeZipFile, collectDir } = require('../core/zip');

const GROUPS = [
  { id: 'jar', name: '模组本体', note: '编译好的 jar，放进 mods 文件夹', empty: '编译通过后出现在这里' },
  { id: 'texture', name: '贴图', note: '游戏里看得见的图案', empty: '画好的贴图会摆在这里' },
  { id: 'model', name: '模型', note: '物品/方块的形状', empty: '生成模型后摆在这里' },
  { id: 'code', name: '代码', note: 'Java 源码', empty: '还没有写代码' },
  { id: 'recipe', name: '配方', note: '合成方式', empty: '还没有配方' },
  { id: 'lang', name: '语言', note: '名字与说明文字', empty: '还没有语言文件' },
  { id: 'package', name: '整包', note: '导出的压缩包', empty: '下载整包后会出现在这里' },
];

const SKIP_DIRS = new Set(['.git', '.gradle', 'node_modules', 'run', '.idea']);

function classify(rel) {
  const lower = rel.toLowerCase();
  // 只有 build/libs 下的 jar 才算产物；依赖缓存里那些同名 jar 不进资产栏
  if (lower.endsWith('.jar')) return lower.includes('build/libs') ? 'jar' : null;
  if (lower.endsWith('.mcaddon') || lower.endsWith('.mcpack')) return 'jar';
  if (lower.endsWith('.png')) return lower.includes('/textures/') ? 'texture' : 'model';
  if (lower.endsWith('.bbmodel')) return 'model';
  if (lower.endsWith('.json')) {
    if (lower.includes('/models/') || lower.includes('/blockstates/')) return 'model';
    if (lower.includes('/recipes/')) return 'recipe';
    if (lower.includes('/lang/')) return 'lang';
    return null;
  }
  if (/\.(java|kt)$/.test(lower)) return 'code';
  if (/\.(ogg|wav|mp3)$/.test(lower)) return 'sound';
  if (lower.endsWith('.zip')) return 'package';
  return null;
}

function scan(projectId, { limit = 400 } = {}) {
  const root = dirs.projectWorkspace(projectId);
  const files = [];
  let total = 0;

  const walk = (dir, rel) => {
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (files.length >= limit) return;
      const relPath = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name)) continue;
        walk(path.join(dir, item.name), relPath);
      } else {
        let stat;
        try { stat = fs.statSync(path.join(dir, item.name)); } catch { continue; }
        if (stat.size > 40 * 1024 * 1024) continue;
        const group = classify(relPath, stat.size);
        if (!group) continue;
        total += 1;
        files.push({
          path: relPath,
          name: item.name,
          group,
          size: stat.size,
          mtime: stat.mtimeMs,
          ext: path.extname(item.name).toLowerCase().slice(1),
        });
      }
    }
  };
  walk(root, '');

  files.sort((a, b) => b.mtime - a.mtime);
  const groups = GROUPS.map((g) => {
    const items = files.filter((f) => f.group === g.id);
    return { ...g, count: items.length };
  }).filter((g) => g.count > 0);

  return { files, groups, total, workspace: root };
}

/** 下载整包：把工作区和说明打成一个 zip 放到 assets/ 下。 */
function bundle(project, { includeBuild = true } = {}) {
  const id = project.id;
  const root = dirs.projectWorkspace(id);
  const skip = ['.git', '.gradle', 'run', 'node_modules'];
  if (!includeBuild) skip.push('build', 'src/generated');
  const entries = collectDir(root, { skip });
  const readme = [
    `# ${project.name || project.meta?.modid || '模组'}`,
    '',
    `- 加载器：${project.meta?.loader || '?'}`,
    `- Minecraft：${project.meta?.mc || '?'}`,
    `- modid：${project.meta?.modid || '?'}`,
    '',
    '## 怎么用',
    project.meta?.loader === 'bedrock'
      ? '- 双击 .mcaddon 导入游戏。'
      : `- 编译好的 jar 在 build/libs/ 里，复制到 .minecraft/mods。\n- 源码就是本包内容，改完用 gradle build 重新编译。`,
    '',
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
  ].join('\n');
  entries.unshift({ name: 'README.md', data: readme });

  const name = `${project.meta?.modid || 'mod'}-${Date.now().toString(36)}.zip`;
  const out = path.join(dirs.projectAssets(id), name);
  writeZipFile(out, entries);
  return { file: out, name, size: fs.statSync(out).size };
}

/** 读单个文件的文本内容（界面上点开代码看一眼）。 */
function readFile(projectId, relPath) {
  const abs = path.join(dirs.projectWorkspace(projectId), relPath);
  const rel = path.relative(dirs.projectWorkspace(projectId), abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('路径越界');
  const stat = fs.statSync(abs);
  if (stat.size > 512 * 1024) throw new Error('文件太大，界面上不展开');
  if (!/\.(java|kt|json|mcmeta|toml|gradle|properties|txt|md|yml|yaml|lang|xml|js|ts)$/i.test(abs)) {
    throw new Error('这个类型的文件不在这里预览');
  }
  return { content: fs.readFileSync(abs, 'utf8'), path: relPath.replace(/\\/g, '/'), size: stat.size };
}

module.exports = { scan, bundle, readFile, GROUPS, classify };