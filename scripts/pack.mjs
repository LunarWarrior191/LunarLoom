/**
 * 打包成 Windows 便携版：dist/LunarLoom-win32-x64/ 里直接是 LunarLoom.exe
 *
 *   npm run pack
 *
 * 用 @electron/packager（不生成安装包、不写注册表），拷走整个目录就能在别的机器跑。
 * 运行期依赖为零，所以不需要额外的 node_modules 裁剪步骤。
 *
 * 没有网也能打：只要 `.electron-cache/` 里留着运行时 zip（或 node_modules 里有），
 * 就把那个 zip 所在的目录当 electronZipDir 交给 packager，不用再下载一遍。
 */
import packager from '@electron/packager';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// 真要下载 Electron 运行时也走国内镜像（本地有 zip 时根本不会联网）
process.env.ELECTRON_MIRROR ||= 'https://npmmirror.com/mirrors/electron/';

/** 在几个常见位置找 electron-v*-win32-x64.zip，找到就用本地打包。 */
function findLocalZip() {
  const roots = [path.join(ROOT, '.electron-cache'), path.join(ROOT, 'node_modules', 'electron')];
  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    for (const item of fs.readdirSync(base, { withFileTypes: true })) {
      const dir = path.join(base, item.name);
      if (!item.isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) {
        if (/^electron-v[\d.]+-win32-x64\.zip$/.test(f)) return dir;
      }
    }
  }
  return '';
}
const localZipDir = findLocalZip();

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
  /^\/\.out/,
  /^\/ui-smoke\.out/,
  /^\/_probe\.txt/,
  /^\/\.probe-electron/,
  /^\/\.run-test/,
  /^\/run\.(out|err)$/,
  /^\/\.gitignore$/,
  /^\/\.git$/,
  /^\/\.git\//,
  /^\/node_modules\/\.cache/,
];

const paths = await packager({
  dir: ROOT,
  out: path.join(ROOT, 'dist'),
  name: 'LunarLoom',
  appVersion: pkg.version,
  platform: 'win32',
  arch: 'x64',
  icon: path.join(ROOT, 'assets', 'icon.ico'),
  asar: true,
  overwrite: true,
  prune: true,
  ignore: IGNORE,
  // 本地有运行时 zip 就直接用，免得每次打包都去下载 100MB+
  ...(localZipDir ? { electronZipDir: localZipDir } : {}),
  win32metadata: {
    CompanyName: 'LunarLoom',
    FileDescription: '月梭 LunarLoom · LUNAR AI Minecraft Mod Harness',
    ProductName: 'LunarLoom',
    InternalName: 'LunarLoom',
  },
});

if (localZipDir) console.log(`用本地运行时打包：${localZipDir}`);

for (const dir of paths) {
  const exe = path.join(dir, 'LunarLoom.exe');
  const ok = fs.existsSync(exe);
  let size = 0;
  if (ok) size = fs.statSync(exe).size;
  console.log(`${ok ? '✓' : '✗'} ${dir}`);
  console.log(`  ${exe}（${(size / 1048576).toFixed(1)} MB）`);
}
console.log('\n把这个目录整个拷走就是绿色版；双击 exe 即可运行。');
