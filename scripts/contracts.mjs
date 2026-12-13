/**
 * 内部一致性检查（不需要 Electron，也不需要起界面）。
 *
 *   node scripts/contracts.js
 *
 * 这个程序有三处容易出错、又不会被"跑一遍"抓到的接缝：
 *   1. preload 暴露的通道 ↔ 主进程真正注册的通道
 *   2. index.html 里的元素 id ↔ app.js 里按 id 取的清单
 *   3. renderer 模块之间的 import ↔ 实际存在的文件/导出
 * 任何一处写错，界面在运行到那一步时才炸。这里一次全查完。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

/* ------------------------------------------------ 1. IPC 通道两边对不对得上 */

const preloadSrc = read('electron/preload.js');
const routerSrc = read('electron/ipc/router.js');

const exposed = new Set([...preloadSrc.matchAll(/invoke\(\s*'([^']+)'/g)].map((m) => m[1]));
for (const m of preloadSrc.matchAll(/invokeOn\(\s*'([^']+)'/g)) exposed.add(m[1]);
const handled = new Set([...routerSrc.matchAll(/handle\(\s*'([^']+)'/g)].map((m) => m[1]));

const missingHandler = [...exposed].filter((c) => !handled.has(c));
const orphanHandler = [...handled].filter((c) => !exposed.has(c));
check('preload 暴露的通道都有主进程 handler', missingHandler.length === 0, missingHandler.join('、') || `${handled.size} 个通道`);
check('主进程没有界面用不到的孤儿通道', orphanHandler.length === 0, orphanHandler.join('、'));

/* ------------------------------------------------ 2. 元素 id 与 app.js 对得上 */

const html = read('renderer/index.html');
const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const appSrc = read('renderer/js/app.js');
const wanted = (() => {
  const m = appSrc.match(/const DOM_IDS\s*=\s*\[([\s\S]*?)\]/) || appSrc.match(/for \(const id of \[([\s\S]*?)\]/);
  if (!m) return [];
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
})();
const missingIds = wanted.filter((id) => !htmlIds.has(id));
check('app.js 要取的 id 都在 index.html 里', missingIds.length === 0, missingIds.join('、') || `${wanted.length} 个 id`);

// 反过来：其它模块 getElementById 的 id 也必须在 html 里
const uiFiles = fs.readdirSync(path.join(ROOT, 'renderer/js/ui')).map((f) => `renderer/js/ui/${f}`);
const strayGets = [];
for (const file of uiFiles) {
  const src = read(file);
  for (const m of src.matchAll(/getElementById\(\s*'([^']+)'\s*\)/g)) {
    if (!htmlIds.has(m[1])) strayGets.push(`${path.basename(file)}:${m[1]}`);
  }
}
check('ui 模块引用的 id 都存在于 html', strayGets.length === 0, strayGets.join('、'));

/* ------------------------------------------------ 3. import 的模块与导出 */

const jsFiles = [];
(function walk(dir) {
  for (const item of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${item.name}`;
    if (item.isDirectory()) walk(rel);
    else if (item.name.endsWith('.js')) jsFiles.push(rel);
  }
})('renderer/js');

const badImports = [];
const badExports = [];
for (const file of jsFiles) {
  const src = read(file);
  for (const m of src.matchAll(/import\s+\{([^}]+)\}\s+from\s+'([^']+)'/g)) {
    const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[2]));
    if (!exists(target)) { badImports.push(`${file} → ${m[2]}（文件不存在）`); continue; }
    const targetSrc = read(target);
    for (const name of names) {
      if (!new RegExp(`export\\s+(const|function|class|let|async function)\\s+${name}\\b`).test(targetSrc)
        && !new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(targetSrc)) {
        badExports.push(`${path.basename(file)} 想要 ${name}，但 ${path.basename(target)} 没有导出`);
      }
    }
  }
}
check('renderer 的 import 路径都存在', badImports.length === 0, badImports.join('、') || `${jsFiles.length} 个模块`);
check('import 的具名导出都真的导出了', badExports.length === 0, badExports.join('、'));

/* ------------------------------------------------ 4. 主进程 require 路径 */

const mainFiles = [];
(function walk(dir) {
  for (const item of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${item.name}`;
    if (item.isDirectory()) walk(rel);
    else if (item.name.endsWith('.js')) mainFiles.push(rel);
  }
})('electron');

const badRequires = [];
for (const file of mainFiles) {
  const src = read(file);
  for (const m of src.matchAll(/require\(\s*'(\.[^']+)'\s*\)/g)) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
    const candidates = [target, `${target}.js`, `${target}/index.js`, `${target}.json`];
    if (!candidates.some((c) => exists(c))) badRequires.push(`${file} → ${m[1]}`);
  }
}
check('主进程的相对 require 都能解析', badRequires.length === 0, badRequires.join('、') || `${mainFiles.length} 个文件`);

/* ------------------------------------------------ 5. 工具的注册名不重复 */

const toolsIndex = read('electron/tools/index.js');
const toolNames = [];
for (const file of fs.readdirSync(path.join(ROOT, 'electron/tools'))) {
  if (!file.endsWith('.js') || file === 'index.js') continue;
  const src = read(`electron/tools/${file}`);
  for (const m of src.matchAll(/\bname:\s*'([a-z_0-9]+)'/g)) toolNames.push(m[1]);
}
const dupes = toolNames.filter((n, i) => toolNames.indexOf(n) !== i);
check('工具名没有重复', dupes.length === 0, dupes.join('、') || `${toolNames.length} 个工具`);
check('工具注册表把每个模块都收进来了',
  ['fs', 'texture', 'image', 'model', 'check', 'build', 'mcapi', 'todo', 'subagent', 'shell', 'web']
    .every((n) => toolsIndex.includes(`./${n}`) || toolsIndex.includes(`./${n === 'mcapi' ? 'mcapi' : n}`)),
  '');

/* ------------------------------------------------ 6. 资源引用 */

const assetRefs = [...html.matchAll(/(?:src|href)="((?!http|data:|#)[^"]+)"/g)].map((m) => m[1]);
const badAssets = assetRefs.filter((ref) => !exists(path.posix.join('renderer', ref)));
check('index.html 的本地资源都存在', badAssets.length === 0, badAssets.join('、') || `${assetRefs.length} 个引用`);

const cssFiles = fs.readdirSync(path.join(ROOT, 'renderer/styles'));
const cssImports = [];
for (const file of cssFiles) {
  const src = read(`renderer/styles/${file}`);
  for (const m of src.matchAll(/@import\s+url\('([^']+)'\)/g)) {
    if (!exists(path.posix.join('renderer/styles', m[1]))) cssImports.push(`${file} → ${m[1]}`);
  }
}
check('css 的 @import 都存在', cssImports.length === 0, cssImports.join('、'));

/* ------------------------------------------------ 7. 打包清单与实际文件 */

const packSrc = read('scripts/pack.mjs');
const entry = JSON.parse(read('package.json')).main;
check('package.json 的 main 存在', exists(entry), entry);
check('打包脚本引用的图标存在', exists('assets/icon.ico') && exists('assets/icon.png'));
const ignored = [...packSrc.matchAll(/\/\^\\\/([^/]+)\//g)].map((m) => m[1]);
check('打包脚本排除了不该进包的东西',
  ['scripts', 'dist', '_analysis'].every((n) => ignored.some((p) => p.includes(n))), ignored.join(' '));

/* ------------------------------------------------ 8. CSS 类名有样式 */

const css = fs.readdirSync(path.join(ROOT, 'renderer/styles')).map((f) => read(`renderer/styles/${f}`)).join('\n');
const classNames = new Set();
for (const file of jsFiles) {
  const src = read(file);
  // el('div', 'a b') / classList.add('x') / className = 'y'
  for (const m of src.matchAll(/\bel\(\s*'[^']*'\s*,\s*'([^']+)'/g)) m[1].split(/\s+/).forEach((c) => c && classNames.add(c));
  for (const m of src.matchAll(/classList\.add\(\s*'([^']+)'/g)) classNames.add(m[1]);
  for (const m of src.matchAll(/className\s*=\s*'([^']+)'/g)) m[1].split(/\s+/).forEach((c) => c && classNames.add(c));
}
const unstyled = [...classNames].filter((c) => !new RegExp(`\\.${c.replace(/[-]/g, '\\-')}(?![\\w-])`).test(css));
check('JS 里用到的样式类都有 CSS 定义', unstyled.length === 0, unstyled.join('、') || `${classNames.size} 个类`);

/* ------------------------------------------------ 9. hidden 真的能藏起来 */

// 这一条是真出过事：.boot / .modal / .shell 都写了 display:flex，
// UA 样式表里的 [hidden]{display:none} 优先级最低会被盖掉，
// 于是「启动屏已隐藏」在 DOM 上是 true，屏幕上却一直盖着那块「正在打开工作台…」。
// jsdom 的 getComputedStyle 不实现 !important 级联，所以只能在静态层面把规则钉住。
const hasHiddenRule = /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/.test(read('renderer/styles/tokens.css'));
check('tokens.css 里有全局 [hidden] 强制隐藏规则', hasHiddenRule);

const bootRule = /\.boot\s*\{[^}]*display\s*:\s*flex/.test(read('renderer/styles/tokens.css'));
check('启动屏自己写了 display（所以必须有上面那条全局规则）', bootRule);

// index.html 里所有带 hidden 属性的元素，其 id/class 若有 display 声明，就必须被全局规则覆盖
const indexHtml = read('renderer/index.html');
const hiddenIds = [...indexHtml.matchAll(/<[^>]*\sid="([\w-]+)"[^>]*\shidden|<[^>]*\shidden[^>]*\sid="([\w-]+)"/g)]
  .map((m) => m[1] || m[2]);
check('首屏有靠 hidden 藏起来的元素', hiddenIds.length >= 3, hiddenIds.join(',') || '一个都没有');

const tokensCss = read('renderer/styles/tokens.css');
const bootOverride = /\.boot\[hidden\][^{]*\{[^}]*display\s*:\s*none/.test(tokensCss);
check('启动屏另有一条专门的 .boot[hidden] 兜底', bootOverride);

/* ------------------------------------------- 10. 渲染层不能用 file:// 加载 */

// 这条也是真出过事：Chromium 会以 CORS 为由拒绝执行 file:// 下的**外部** ES module，
// 于是 <script type="module" src="js/app.js"> 根本不运行，界面永远停在启动屏。
// 所以主进程必须用自定义协议（app://）加载 index.html，不能 loadFile。
const mainJs = read('electron/main.js');
const indexHtml2 = read('renderer/index.html');
const usesModuleScript = /<script\s+type="module"\s+src=/.test(indexHtml2);
check('渲染层是外部 ES module（所以必须走协议加载）', usesModuleScript);
check('主进程注册了 app 协议', /registerSchemesAsPrivileged\(\[[\s\S]*scheme:\s*'app'/.test(mainJs));
check('主进程用 app:// 加载界面', /loadURL\(\s*['"]app:\/\//.test(mainJs));
check('主进程没有再用 loadFile 加载 index.html', !/loadFile\([\s\S]{0,120}index\.html/.test(mainJs));
check('app 协议给了 JS 正确的 MIME',
  /'\.js':\s*'text\/javascript/.test(mainJs), '缺 text/javascript 时 module 仍然不执行');

/* ------------------------------------------------ 11. 名字只有一套 */

// 改名之后最容易漏的就是「某处还叫旧名」——打包出来的 exe 叫新名、
// 窗口标题和文档还叫旧名，用户下载回来会发现两个名字打架。
const pkg = JSON.parse(read('package.json'));
check('包名是 lunar-rig', pkg.name === 'lunar-rig', pkg.name);
check('产品名是 LunarLoom', pkg.productName === 'LunarLoom', pkg.productName);
check('命令行给了 lrig 和 lunar 两个入口',
  !!(pkg.bin?.lrig && pkg.bin?.lunar && pkg.bin?.['lunar-rig']),
  Object.keys(pkg.bin || {}).join(','));
check('CLI 入口文件都在', ['bin/lrig.mjs', 'bin/lunar.mjs'].every(exists));
check('窗口标题用新名', /title:\s*'LunarLoom'/.test(mainJs));
check('界面标题里有中文名', /月梭/.test(indexHtml2) && /LunarLoom/.test(indexHtml2));
check('界面有副标 LUNAR AI Minecraft Mod Harness', /LUNAR AI Minecraft Mod Harness/.test(indexHtml2));
check('数据目录改名后带旧目录迁移', /migrateLegacyRoot/.test(mainJs) && /AutoMods Desktop/.test(read('electron/core/paths.js')));
check('环境变量新名还认旧名',
  /LUNAR_DATA_DIR/.test(read('electron/core/paths.js')) && /AUTOMODS_DATA_DIR/.test(read('electron/core/paths.js')));

const shipped = ['package.json', 'electron/main.js', 'renderer/index.html', 'renderer/js/app.js',
  'renderer/js/ui/settings.js', 'electron/kernel/prompts.js', 'electron/preload.js'];
const leftovers = shipped.filter((rel) => /AutoMods|automods/.test(read(rel)));
check('出货文件里没有旧名残留', leftovers.length === 0, leftovers.join(','));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log(`失败项：${failed.map((f) => `${f.name}${f.extra ? `（${f.extra}）` : ''}`).join('、')}`);
  process.exitCode = 1;
}