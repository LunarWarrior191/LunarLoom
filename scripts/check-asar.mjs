import asar from '@electron/asar';
import fs from 'node:fs';
import path from 'node:path';

const ASAR = 'dist/LunarLoom-win32-x64/resources/app.asar';
// 和 repack-asar.mjs 保持同一份排除清单，否则会把「本来就不该进包的东西」报成缺失
const SKIP = new Set(['node_modules', '.git', 'dist', 'scripts', '.e2e-data', '.ui-test', '.npm-cache',
  '.electron-cache', 'vendor', '_analysis', 'out', '.out', '.probe-electron', '.run-test']);

const entries = asar.listPackage(ASAR).map((p) => p.split(/[\\/]/).filter(Boolean).join('/')).filter(Boolean);
const inAsar = new Set(entries);
const asarFiles = entries.filter((p) => !fs.existsSync(path.join(process.cwd(), p)) || fs.statSync(path.join(process.cwd(), p)).isFile());

const disk = [];
(function walk(dir, rel) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(item.name)) continue;
    const r = rel ? `${rel}/${item.name}` : item.name;
    if (item.isDirectory()) walk(path.join(dir, item.name), r);
    else disk.push(r);
  }
}(process.cwd(), ''));

const missing = disk.filter((f) => !inAsar.has(f));
// asar 里的目录条目不算「多的文件」
const extra = asarFiles.filter((f) => !disk.includes(f));

console.log(`asar 文件 ${asarFiles.length} / 磁盘文件 ${disk.length}`);
console.log(`asar 里缺的：${missing.join(', ') || '无'}`);
console.log(`asar 里多的：${extra.join(', ') || '无'}`);
if (missing.length || extra.length) process.exitCode = 1;
