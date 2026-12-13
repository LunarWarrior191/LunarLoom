/**
 * 给两个工坊出图：贴着看它到底长什么样。
 *
 *   node scripts/ui-workshops.mjs
 *
 * 做法和 ui-preview.mjs 一样 —— 无头 Edge/Chrome 加载真实 index.html，
 * 用一个假的 window.api 顶替主进程。区别是这里连贴图都是**真的**：
 * 候选图用 electron/core/pixel.js 现画出来，转成 dataURL 塞进假接口，
 * 所以截图里那几张 16×16 就是工坊真会画出来的东西，不是摆拍。
 *
 * 输出：.out/texture-workshop.png、.out/model-workshop.png
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = path.join(ROOT, '.out');
const require = createRequire(import.meta.url);
const pixel = require(path.join(ROOT, 'electron/core/pixel'));
const png = require(path.join(ROOT, 'electron/core/png'));
const forms = require(path.join(ROOT, 'electron/tools/model-forms'));
const textureTool = require(path.join(ROOT, 'electron/tools/texture'));

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

function findBrowser() {
  for (const file of BROWSERS) if (fs.existsSync(file)) return file;
  return '';
}

/* ------------------------------------------------------------ 真图 */

const RUBY = { base: '#d94f6a', shade: '#7c1e33', light: '#ffb3c1' };
const STONE = { base: '#8b8b8b', shade: '#4a4a4a', light: '#c8c8c8' };
const WOOD = { base: '#a5702f', shade: '#6b4319', light: '#d0a05a' };

function dataURL(opts) {
  const img = pixel.drawTexture(opts).img;
  return `data:image/png;base64,${png.encode(img).toString('base64')}`;
}

/** 工坊里那几格候选：每种用途准备 9 张，够界面上「一次画 9 张」用。 */
const GEM_VARIANTS = Array.from({ length: 9 }, (_, i) => ({
  seed: `0#${i}`,
  dataURL: dataURL({ kind: 'item', shape: 'gem', size: 16, seed: `ruby|16|item|0#${i}`, ...RUBY }),
}));
const RUBY_STONE_VARIANTS = Array.from({ length: 9 }, (_, i) => ({
  seed: `0#${i}`,
  dataURL: dataURL({ kind: 'block', pattern: 'cobble', size: 16, seed: `ruby|16|block|0#${i}`, ...RUBY }),
}));
const STONE_VARIANTS = Array.from({ length: 9 }, (_, i) => ({
  seed: `0#${i}`,
  dataURL: dataURL({ kind: 'block', pattern: 'cobble', size: 16, seed: `stone|16|block|0#${i}`, ...STONE }),
}));

const SHAPE_OPTIONS = forms ? Object.entries(forms.SHAPES).map(([id, s]) => ({ id, name: s.name, slots: s.slots, state: s.state })) : [];

const STUB = `
window.api = (() => {
  const ok = (data) => Promise.resolve({ ok: true, data });
  const projects = [{ id: 'p1', name: '红宝石模组', loader: 'fabric', mc: '1.21.1', status: 'idle', updatedAt: Date.now() }];
  const transcript = [
    { type: 'user', text: '做一个红宝石方块' },
    { type: 'started', at: Date.now() },
    { type: 'say', text: '好，我先把方块和贴图的框架搭起来。' },
    { type: 'run_end', how: 'done', ms: 9000 }
  ];
  const cfg = {
    version: 1,
    ui: { theme: 'light', sidebarOpen: true, planMode: false },
    llm: { activeProfileId: 'p1', crew: 'auto',
      profiles: [{ id: 'p1', name: '本地示例', kind: 'openai', baseURL: 'http://127.0.0.1:1/v1',
        apiKey: '••••1234', hasKey: true, model: 'demo-model', contextWindow: 128000,
        maxTokens: 4096, temperature: 0.3, reasoning: 'off', headers: {}, toolMode: 'native' }] },
    image: { enabled: false, kind: 'procedural', apiKey: '', hasKey: false },
    web: { enabled: false, provider: 'tavily', baseURL: '', apiKey: '', hasKey: false },
    toolchain: { javaPath: '', gradlePath: '', autoDownloadJdk: true, gradleVersion: '8.10.2', jdkRelease: 21 },
    build: { timeoutSeconds: 900, offline: false },
    kernel: { maxSteps: 160 },
    paths: { lastProject: 'p1' },
  };
  const GEM = ${JSON.stringify(GEM_VARIANTS)};
  const STONE = ${JSON.stringify(STONE_VARIANTS)};
  const RUBY_STONE = ${JSON.stringify(RUBY_STONE_VARIANTS)};
  const FILES = [
    'src/main/resources/assets/rubymod/models/block/ruby_block.json',
    'src/main/resources/assets/rubymod/blockstates/ruby_block.json',
    'src/main/resources/assets/rubymod/models/item/ruby_block.json',
    'src/main/resources/assets/rubymod/textures/block/ruby_block.png',
    'src/main/resources/assets/rubymod/lang/zh_cn.json',
    'src/main/resources/assets/rubymod/lang/en_us.json',
  ];
  return {
    config: { get: () => ok(cfg), save: (c) => ok(c), presets: () => ok({ PRESETS: [], IMAGE_PRESETS: [] }), testProfile: () => ok({ ok: true, ms: 12, reply: '可用' }) },
    targets: {
      families: () => ok([{ family: '1.21.1', java: 21, readiness: 'verified', loaders: [{ loader: 'fabric', id: 'fabric-1.21.1', readiness: 'verified', java: 21 }] }]),
      list: () => ok([]), java: () => ok(21),
    },
    project: {
      list: () => ok(projects),
      create: () => ok({ project: { id: 'p1', name: '新工程', meta: {}, target: {} } }),
      open: () => ok({ project: { id: 'p1', name: '红宝石模组', title: '红宝石模组', meta: { loader: 'fabric', mc: '1.21.1', modid: 'rubymod' }, todos: [] }, transcript, assets: { files: [], groups: [], total: 0 } }),
      update: () => ok({}), remove: () => ok(true), transcript: () => ok(transcript), clearTranscript: () => ok(true),
    },
    renameProject: (id, name) => ok({ id, name }),
    kernel: { send: () => ok({ started: true }), stop: () => ok(true), steer: () => ok(true), status: () => ok({ running: false }), plan: () => ok({ title: '方案', ideas: [], build: '' }) },
    assets: { scan: () => ok({ files: [], groups: [], total: 0 }), read: () => ok({ content: '' }), bundle: () => ok({ name: 'a.zip', size: 1, file: '' }), saveAs: () => ok({ file: '' }), openFolder: () => ok(true), openExternal: () => ok(true) },
    uploads: { pick: () => ok([]), read: () => ok({ content: '' }) },
    versions: { list: () => ok([]), snapshot: () => ok({ name: 'v2' }), restore: () => ok(true) },
    toolchain: { diagnose: () => ok({ java: null, gradle: null }), installJdk: () => ok({}), installGradle: () => ok({}) },
    build: { run: () => ok({ ok: true }) },
    tools: {
      // 图案/形状/色板全走真清单，界面下拉框里那一串就是引擎里的表
      textureOptions: () => ok({
        patterns: ${JSON.stringify(pixel.PATTERNS)},
        shapes: ${JSON.stringify(pixel.SHAPE_LIST)},
        palettes: ${JSON.stringify(textureTool.PALETTES.map(({ keys, ...p }) => p))},
      }),
      // 候选按界面要的张数切（一次画 9 张就真给 9 张），色板选 ruby 时也给红色的
      textureVariants: (args) => {
        const source = args && args.kind === 'block'
          ? (args.palette === 'ruby' ? RUBY_STONE : STONE)
          : GEM;
        const n = Math.max(1, Math.min(9, Number(args && args.count) || 4));
        return ok({ variants: source.slice(0, n) });
      },
      texture: (args) => ok({ path: 'src/main/resources/assets/rubymod/textures/' + (args.kind === 'block' ? 'block' : 'item') + '/' + (args.name || 'ruby') + '.png', meta: {} }),
      modelOptions: () => ok({ shapes: ${JSON.stringify(SHAPE_OPTIONS)} }),
      model: (args) => ok({
        path: FILES[0], files: FILES,
        slots: { all: (args.name || 'ruby_block') },
        shape: args.shape || 'cube_all', missing: [],
        content: '生成整套「' + (args.name || 'ruby_block') + '」（形态 ' + (args.shape || 'cube_all') + '）：6 个文件',
        model: null,
      }),
    },
    app: { meta: () => ok({ version: '1.0.0', electron: '33', platform: 'win32-x64', paths: { userData: 'C:\\\\data', projects: 'C:\\\\p', toolchain: 'C:\\\\t', logs: 'C:\\\\l' }, logFile: 'C:\\\\l\\\\app.log' }), openPath: () => ok(''), logTail: () => ok(''), revealFile: () => ok(true) },
    onKernelEvent: () => () => {},
  };
})();
`;

/* ------------------------------------------------------------ 页面 */

/**
 * @param {'texture'|'model'} which
 */
function buildProbeHtml(which) {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  const drive = `<script>
  (() => {
    const which = ${JSON.stringify(which)};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const ready = async () => {
      for (let i = 0; i < 60; i += 1) {
        const boot = document.getElementById('boot');
        if (boot && boot.hidden === true) return true;
        await wait(100);
      }
      return false;
    };
    setTimeout(async () => {
      try {
      await ready();
      await wait(400);
      if (which === 'texture') {
        // 画图期间按钮是禁用的：每改一项都等它画完，否则后面的改动会被 busy 挡掉
        const settle = async () => {
          for (let i = 0; i < 40; i += 1) {
            if (!document.getElementById('texShuffle').disabled) return true;
            await wait(50);
          }
          return false;
        };
        const setField = async (id, value) => {
          const node = document.getElementById(id);
          node.value = value;
          node.dispatchEvent(new Event('change', { bubbles: true }));
          await settle();
          await wait(80);
        };
        document.getElementById('openTexturesQuick').click();
        await settle();
        // 方块用途下面才有「平铺看接缝」那块，截图里也才看得出效果
        await setField('texKind', 'block');
        const prompt = document.getElementById('texPrompt');
        prompt.value = '红宝石做的方块';
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(100);
        await setField('texCount', '6');
        // 点名一套色板（工坊里做系列方块就靠它统一色系）
        const palette = document.getElementById('texPalette');
        const ruby = [...palette.options].find((o) => o.value === 'ruby');
        if (ruby) await setField('texPalette', ruby.value);
        document.getElementById('texShuffle').click();
        await settle();
        await wait(200);
        const cells = document.querySelectorAll('#texVariants .variant');
        if (cells[2]) cells[2].click();
        await wait(200);
        // 4× 放大
        for (const btn of document.getElementById('texZoom').children) {
          if (btn.dataset.zoom === '4') btn.click();
        }
        await wait(200);
      } else {
        document.getElementById('openModelQuick').click();
        await wait(400);
        const name = document.getElementById('modelName');
        name.value = 'ruby_block';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('modelKind').value = 'set';
        document.getElementById('modelKind').dispatchEvent(new Event('change', { bubbles: true }));
        await wait(200);
        const shape = document.getElementById('modelShape');
        shape.value = 'cube_bottom_top';
        shape.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(200);
        document.getElementById('modelLangName').value = '红宝石方块';
        document.getElementById('modelPrompt').value = '红宝石质感的方块';
        document.getElementById('modelGo').click();
        await wait(1200);
      }
      // 把关键事实写进 title：无头模式下这是把 DOM 状态带出来的最省事的通道
      const box = (node) => {
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      };
      document.title = JSON.stringify(which === 'texture'
        ? {
          which,
          variants: document.querySelectorAll('#texVariants .variant').length,
          countSel: document.getElementById('texCount').value,
          kindSel: document.getElementById('texKind').value,
          chosen: document.querySelectorAll('#texVariants .variant.on').length,
          distinct: new Set([...document.querySelectorAll('#texVariants .variant canvas')]
            .map((n) => { try { return n.toDataURL(); } catch { return Math.random(); } })).size,
          patterns: document.getElementById('texPattern').options.length,
          palettes: document.getElementById('texPalette').options.length,
          palettePicked: document.getElementById('texPalette').value,
          zooms: document.getElementById('texZoom').children.length,
          zoomOn: (() => { const on = document.querySelector('#texZoom .zoom-btn.on'); return on ? on.dataset.zoom : null; })(),
          tiledPainted: (() => {
            const c = document.getElementById('texTiled');
            if (!c) return false;
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n += 1;
            return n > 0;
          })(),
          tiledVisible: !document.getElementById('texTiledWrap').hidden,
          previewCanvas: box(document.querySelector('#texPreview canvas')),
          modal: box(document.getElementById('textureModal').firstElementChild),
          scrolls: (() => { const m = document.getElementById('textureModal').firstElementChild; return m ? m.scrollHeight > m.clientHeight + 4 : null; })(),
          hint: document.getElementById('texHint').textContent.slice(0, 60),
        }
        : {
          which,
          shapes: document.getElementById('modelShape').options.length,
          slots: document.querySelectorAll('#modelSlots input').length,
          previewCanvas: box(document.querySelector('#modelPreview canvas')),
          files: document.getElementById('modelFiles').textContent.split(String.fromCharCode(10)).length,
          modal: box(document.getElementById('modelModal').firstElementChild),
          hint: document.getElementById('modelHint').textContent.slice(0, 60),
        });
      } catch (err) {
        document.title = JSON.stringify({ which, error: String(err && err.message || err) });
      }
    }, 600);
  })();
  </script>`;
  return html
    .replace('<script type="module"', `<script>${STUB}</script>\n  <script type="module"`)
    .replace('</body>', `${drive}\n</body>`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function startServer(which) {
  const root = path.join(ROOT, 'renderer');
  const probeHtml = buildProbeHtml(which);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/_workshop.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(probeHtml);
      return;
    }
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const abs = path.join(root, rel);
    if (!abs.startsWith(root) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream' });
    res.end(fs.readFileSync(abs));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function runBrowser(browser, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, args, { windowsHide: true });
    let stdout = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('浏览器超时')); }, 90000);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => { clearTimeout(timer); resolve(stdout); });
  });
}

async function shoot(browser, which, outFile) {
  const { server, port } = await startServer(which);
  try {
    await runBrowser(browser, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=1200,980', '--virtual-time-budget=12000',
      `--screenshot=${outFile}`, `http://127.0.0.1:${port}/_workshop.html`,
    ]);
    const ok = fs.existsSync(outFile) && fs.statSync(outFile).size > 20000;
    console.log(`${ok ? '✓' : '✗'} ${path.relative(ROOT, outFile)}${ok ? `（${(fs.statSync(outFile).size / 1024).toFixed(0)} KB）` : ''}`);
    if (!ok) process.exitCode = 1;

    // 再跑一遍，把 DOM 状态读出来（截图只能证明"有东西"，这个能证明"是什么"）
    const dom = await runBrowser(browser, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=12000',
      '--dump-dom', `http://127.0.0.1:${port}/_workshop.html`,
    ]);
    const match = dom.match(/<title>(\{[\s\S]*?\})<\/title>/);
    if (match) {
      const state = JSON.parse(match[1].replace(/&quot;/g, '"'));
      console.log(`  ${JSON.stringify(state)}`);
      const good = state.which === 'texture'
        ? state.variants >= 6 && state.chosen === 1 && state.patterns > 3
          // 「张张不同」在 ipc-workshops.js 里按字节比过；这里只报数，
          // 因为它比的是画布缩略图，六张相近的图缩小后可能撞成一样。
          && state.palettes > 6 && !!state.palettePicked
          && state.zooms >= 4 && state.zoomOn === '4'
          && state.tiledPainted === true && state.tiledVisible === true
          && Array.isArray(state.previewCanvas) && state.previewCanvas[0] > 60
          && Array.isArray(state.modal) && state.modal[1] <= 940 && state.scrolls === false
        : state.shapes >= 18 && state.slots === 3
          && Array.isArray(state.previewCanvas) && state.previewCanvas[0] > 200
          && state.previewCanvas[1] <= 340 // 预览不能高到把弹层顶出屏幕
          && state.files >= 5
          && Array.isArray(state.modal) && state.modal[1] <= 940;
      if (!good) process.exitCode = 1;
    } else {
      const at = dom.indexOf('<title>');
      console.log(`  （没读到界面状态）title 片段：${at >= 0 ? dom.slice(at, at + 240) : '（连 title 都没有）'}`);
      process.exitCode = 1;
    }
  } finally {
    server.close();
  }
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('没找到 Edge / Chrome，跳过截图。');
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await shoot(browser, 'texture', path.join(OUT_DIR, 'texture-workshop.png'));
  await shoot(browser, 'model', path.join(OUT_DIR, 'model-workshop.png'));
  console.log(`\n浏览器：${browser}`);
}

main().catch((err) => {
  console.error('截图失败：', err.message);
  process.exitCode = 2;
});
