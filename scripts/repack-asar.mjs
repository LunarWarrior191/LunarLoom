/**
 * 把当前源码重新打进已经存在的 dist 便携版里（只重建 app.asar）。
 *
 *   node scripts/repack-asar.mjs
 *
 * 和 scripts/pack.mjs 的区别：那个要重新下 Electron 运行时（几十 MB，没网就卡住），
 * 这个只换里面的 app.asar —— 代码改了、Electron 版本没变时用它就够了，几秒钟。
 */
import asar from '@electron/asar';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(ROOT, 'dist', 'LunarLoom-win32-x64');
const TARGET = path.join(DIST, 'resources', 'app.asar');

/** 和 pack.mjs 一样的排除清单：测试、分析产物、打包工具本身都不该进包。 */
const IGNORE = [
  /^\/_analysis/,
  /^\/\.e2e-data/,
  /^\/\.ui-test/,
  /^\/\.npm-cache/,
  /^\/\.electron-cache/,
  /^\/dist/,
  /^\/scripts/,
  /^\/vendor/,
  /^\/out/,
  /^\/ui-smoke\.out/,
  /^\/_probe\.txt/,
  /^\/\.gitignore$/,
  /^\/\.git$/,
  /^\/\.git\//,
  /^\/node_modules\/\.cache/,
];

if (!fs.existsSync(TARGET)) {
  console.error(`没找到 ${TARGET}，先跑一次 npm run pack 生成便携版。`);
  process.exit(1);
}

// asar 打包不接受排除函数，先把要进包的东西复制到临时目录
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-stage-'));
const skipTop = new Set(['.git', '.e2e-data', '.ui-test', '.npm-cache', '.electron-cache', 'dist',
  'scripts', 'vendor', 'out', '.out', 'ui-smoke.out', '_analysis', '.probe-electron', '.run-test']);

// 运行期依赖为零（build/express 这些东西一个都没用），所以 node_modules 整个不进包 ——
// 旧包里 app.asar 只有 0.5 MB 就是这个原因。
const RUNTIME_DEPS = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies || {});

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const item of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, item.name);
    const dst = path.join(to, item.name);
    if (item.isDirectory()) {
      if (from === ROOT && skipTop.has(item.name)) continue;
      if (from === ROOT && item.name === 'node_modules' && RUNTIME_DEPS.length === 0) continue;
      if (item.name === '.cache') continue;
      copyDir(src, dst);
    } else if (item.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

copyDir(ROOT, stage);
// 排除清单里剩下的几条零散文件
for (const junk of ['_probe.txt']) {
  fs.rmSync(path.join(stage, junk), { force: true });
}

const oldSize = fs.statSync(TARGET).size;
fs.rmSync(TARGET, { force: true });
await asar.createPackage(stage, TARGET);
fs.rmSync(stage, { recursive: true, force: true });

const size = fs.statSync(TARGET).size;
const stamp = fs.statSync(TARGET).mtime.toLocaleString('zh-CN');
console.log(`✓ ${TARGET}`);
console.log(`  ${(oldSize / 1048576).toFixed(2)} MB → ${(size / 1048576).toFixed(2)} MB（${stamp}）`);
console.log(`  排除：${IGNORE.length} 条规则 + ${[...skipTop].join(' ')}`);
console.log('\n双击 dist/LunarLoom-win32-x64/LunarLoom.exe 就是新版本。');
