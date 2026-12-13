/**
 * 一次性改名脚本：LunarLoom → LunarLoom（月梭）。
 *
 *   node scripts/rename-once.mjs
 *
 * 只改源码文件；dist/、_analysis/、.e2e-data/ 这些产物不动（重新打包即可）。
 * 改完自己就失效（品牌名已经不是旧的了），留着当记录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SKIP_DIRS = new Set(['node_modules', 'dist', '_analysis', '.e2e-data', '.ui-test', '.npm-cache',
  '.electron-cache', '.git', 'vendor', 'out', '.out', '.probe-electron', '.run-test']);

const RULES = [
  // 环境变量：先新后旧（旧名留作兼容）
  [/process\.env\.AUTOMODS_DATA_DIR/g, 'process.env.LUNAR_DATA_DIR'],
  [/process\.env\.AUTOMODS_QUIET/g, 'process.env.LUNAR_QUIET'],
  [/'LUNAR_DATA_DIR'/g, "'LUNAR_DATA_DIR'"],
  [/'LUNAR_QUIET'/g, "'LUNAR_QUIET'"],
  // 打包标识
  [/LunarLoom/g, 'LunarLoom'],
  [/LunarLoom-win32-x64/g, 'LunarLoom-win32-x64'],
  [/LunarLoom\.exe/g, 'LunarLoom.exe'],
  [/LunarLoom/g, 'LunarLoom'],
  [/LunarLoom/g, 'LunarLoom'],
  // 包名 / 临时目录前缀
  [/"lunar-rig"/g, '"lunar-rig"'],
  [/lunar-rig/g, 'lunar-rig'],
  [/lunar-/g, 'lunar-'],
];

let changed = [];
function walk(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.') && item.name !== '.gitignore') {
      if (SKIP_DIRS.has(item.name)) continue;
    }
    const abs = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (SKIP_DIRS.has(item.name)) continue;
      walk(abs);
      continue;
    }
    if (!/\.(js|mjs|cjs|json|html|css|md|txt)$/.test(item.name)) continue;
    if (item.name === 'package-lock.json') continue;
    const before = fs.readFileSync(abs, 'utf8');
    let after = before;
    for (const [re, to] of RULES) after = after.replace(re, to);
    if (after !== before) {
      fs.writeFileSync(abs, after, 'utf8');
      changed.push(path.relative(ROOT, abs));
    }
  }
}
walk(ROOT);
console.log(`改了 ${changed.length} 个文件：`);
for (const f of changed) console.log('  ' + f);
