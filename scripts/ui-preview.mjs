/**
 * 用无头 Chromium 真的渲染一遍界面，出图给人看。
 *
 *   node scripts/ui-preview.mjs
 *
 * 为什么需要它：这个项目在没有桌面的环境里跑不起 Electron 本体（图形初始化就崩），
 * 但 jsdom 有个致命的盲区 —— 它不实现 CSS 级联的 !important，
 * 「启动屏明明 hidden 了却还盖在最上面」这种问题在 jsdom 里永远是绿的。
 *
 * 这里拿系统自带的 Edge/Chrome 无头模式加载真实的 index.html，
 * 用一个假的 window.api 顶替主进程，然后截图。看到的像素就是用户看到的像素。
 *
 * 注意：截图里的内容是假数据（一份示例对话 + 一个示例工程）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = path.join(ROOT, '.out');
const SHOT = path.join(OUT_DIR, 'ui-preview.png');
const PROBE = path.join(ROOT, 'renderer', '_preview.html');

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

/** 假的 window.api：形状要和 preload 暴露的一致，否则 boot() 会直接抛。 */
const STUB = `
window.api = (() => {
  const ok = (data) => Promise.resolve({ ok: true, data });
  const projects = [{ id: 'p1', name: '魔法南瓜灯', loader: 'fabric', mc: '1.21.1', status: 'idle', updatedAt: Date.now() }];
  const transcript = [
    { type: 'user', text: '做一个会发光的魔法南瓜灯' },
    { type: 'started', at: Date.now() },
    { type: 'say', text: '好，我先看一下工程现状。' },
    { type: 'tool', id: 't1', name: 'ls', brief: '', at: Date.now() },
    { type: 'tool_done', id: 't1', name: 'ls', ok: true, summary: 'src/main/java/…' },
    { type: 'tool', id: 't2', name: 'mc_texture', brief: 'pumpkin.png', at: Date.now() },
    { type: 'tool_done', id: 't2', name: 'mc_texture', ok: true, summary: '画好了 16×16' },
    { type: 'todos', items: [{ text: '写主类', done: true }, { text: '画贴图', done: true }, { text: '加配方', done: false }] },
    { type: 'say', text: '主类和贴图都好了，接下来写配方：\\n\\n- 南瓜 + 萤石粉\\n- 合成后夜里会发光' },
    { type: 'run_end', how: 'done', ms: 18000 }
  ];
  const cfg = {
    version: 1,
    ui: { theme: 'light', sidebarOpen: true, planMode: false },
    llm: {
      activeProfileId: 'p1', crew: 'auto',
      profiles: [{ id: 'p1', name: '本地示例', kind: 'openai', baseURL: 'http://127.0.0.1:1/v1',
        apiKey: '••••1234', hasKey: true, model: 'demo-model', contextWindow: 128000,
        maxTokens: 4096, temperature: 0.3, reasoning: 'off', headers: {}, toolMode: 'native' }],
    },
    image: { enabled: false, kind: 'procedural', apiKey: '', hasKey: false },
    web: { enabled: false, provider: 'tavily', baseURL: '', apiKey: '', hasKey: false },
    toolchain: { javaPath: '', gradlePath: '', autoDownloadJdk: true, gradleVersion: '8.10.2', jdkRelease: 21 },
    build: { timeoutSeconds: 900, offline: false },
    kernel: { maxSteps: 160 },
    paths: { lastProject: 'p1' },
  };
  return {
    config: { get: () => ok(cfg), save: (c) => ok(c), presets: () => ok({ PRESETS: [], IMAGE_PRESETS: [] }), testProfile: () => ok({ ok: true, ms: 12, reply: '可用' }) },
    targets: {
      families: () => ok([{ family: '1.21.1', java: 21, readiness: 'verified', loaders: [{ loader: 'fabric', id: 'fabric-1.21.1', readiness: 'verified', java: 21 }] },
        { family: 'bedrock', java: 0, readiness: 'verified', loaders: [{ loader: 'bedrock', id: 'bedrock-addon', readiness: 'verified', java: 0 }] }]),
      list: () => ok([]), java: () => ok(21),
    },
    project: {
      list: () => ok(projects),
      create: () => ok({ project: { id: 'p1', name: '新工程', meta: {}, target: {} } }),
      open: () => ok({ project: { id: 'p1', name: '魔法南瓜灯', title: '魔法南瓜灯', meta: { loader: 'fabric', mc: '1.21.1', modid: 'magic_pumpkin' }, todos: [] }, transcript, assets: { files: [], groups: [], total: 0 } }),
      update: () => ok({}), remove: () => ok(true), transcript: () => ok(transcript), clearTranscript: () => ok(true),
    },
    renameProject: (id, name) => ok({ id, name }),
    kernel: { send: () => ok({ started: true }), stop: () => ok(true), steer: () => ok(true), status: () => ok({ running: false }), plan: () => ok({ title: '方案', ideas: [], build: '' }) },
    assets: { scan: () => ok({ files: [], groups: [], total: 0 }), read: () => ok({ content: '' }), bundle: () => ok({ name: 'a.zip', size: 1, file: '' }), saveAs: () => ok({ file: '' }), openFolder: () => ok(true), openExternal: () => ok(true) },
    uploads: { pick: () => ok([]) },
    versions: { list: () => ok([{ name: 'before', label: '开工前', at: Date.now(), size: 2048, exists: true }]), snapshot: () => ok({ name: 'v2' }), restore: () => ok(true) },
    toolchain: { diagnose: () => ok({ java: null, gradle: null }), installJdk: () => ok({}), installGradle: () => ok({}) },
    build: { run: () => ok({ ok: true }) },
    tools: { texture: () => ok({ path: '' }) },
    app: { meta: () => ok({ version: '1.0.0', electron: '33', platform: 'win32-x64', paths: { userData: 'C:\\\\data', projects: 'C:\\\\p', toolchain: 'C:\\\\t', logs: 'C:\\\\l' }, logFile: 'C:\\\\l\\\\app.log' }), openPath: () => ok(''), logTail: () => ok(''), revealFile: () => ok(true) },
    onKernelEvent: () => () => {},
  };
})();
`;

function buildProbeHtml() {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  // 假的 api 必须在 app.js（module）之前执行
  const state = `<script>
  setTimeout(() => {
    const q = (id) => document.getElementById(id);
    const boot = q('boot'), shell = q('shell');
    const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    document.title = JSON.stringify({
      bootHidden: boot ? boot.hidden : null,
      bootDisplay: boot ? getComputedStyle(boot).display : null,
      bootText: boot ? boot.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80) : '',
      shellHidden: shell ? shell.hidden : null,
      shellDisplay: shell ? getComputedStyle(shell).display : null,
      shellBox: shell ? box(shell) : null,
      composerBox: q('composer') ? box(q('composer')) : null,
      fatal: q('fatalBar') ? q('fatalBar').textContent.trim().slice(0, 120) : '',
      projects: document.querySelectorAll('.project-item').length,
      aiMsgs: document.querySelectorAll('.msg-ai').length,
      toolRows: document.querySelectorAll('.tool-row').length,
      starters: document.querySelectorAll('.starter').length,
    });
  }, 2500);
  </script>`;
  return html
    .replace('<script type="module"', `<script>${STUB}</script>\n  <script type="module"`)
    .replace('</body>', `${state}\n</body>`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

/**
 * 起一个只在 127.0.0.1 上的静态服务。
 * 不能用 file:// —— 真实浏览器会以 CORS 为由拒绝执行 file:// 下的外部 ES module，
 * 那正是这个程序一开始「卡在正在打开工作台」的根因。用 http 才和 app:// 同构。
 */
async function startServer() {
  const root = path.join(ROOT, 'renderer');
  const probeHtml = buildProbeHtml();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/_preview.html') {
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}

/**
 * 跑一次浏览器并等它退出。
 * 必须异步：静态服务就在这个进程里，用 execFileSync 会卡住事件循环，
 * 浏览器等不到响应，两边一起挂死（第一次就是这么超时的）。
 */
function runBrowser(browser, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('浏览器超时'));
    }, 90000);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => { clearTimeout(timer); resolve({ stdout, stderr }); });
  });
}

function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('没找到 Edge / Chrome，跳过头less 截图（jsdom 冒烟测试不受影响）。');
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  startServer().then(async ({ server, port }) => {
    const url = `http://127.0.0.1:${port}/_preview.html`;
    const common = ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=1480,940', '--virtual-time-budget=8000'];
    try {
      // 1) 截图
      await runBrowser(browser, [...common, `--screenshot=${SHOT}`, url]);

      // 2) 把关键的 computed style 掏出来 —— 这是 jsdom 测不了的那部分
      const { stdout: domDump } = await runBrowser(browser, [...common, '--dump-dom', url]);
      const titleMatch = domDump.match(/<title>(\{[\s\S]*?\})<\/title>/);
      const state = titleMatch ? JSON.parse(titleMatch[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')) : null;

      console.log(`✓ 截图：${path.relative(ROOT, SHOT)}${fs.existsSync(SHOT) ? `（${(fs.statSync(SHOT).size / 1024).toFixed(0)} KB）` : '（没写出来）'}`);
      if (state) {
        console.log(`  启动屏  hidden=${state.bootHidden}  display=${state.bootDisplay}  文本「${state.bootText}」`);
        console.log(`  主界面  hidden=${state.shellHidden}  display=${state.shellDisplay}`);
        console.log(`  错误条  ${state.fatal || '（空）'}`);
        console.log(`  侧栏工程 ${state.projects} · AI 气泡 ${state.aiMsgs} · 工具卡 ${state.toolRows} · 起始提示 ${state.starters}`);
        console.log(`  主界面尺寸 ${state.shellBox?.join('×') || '?'} · 输入区 ${state.composerBox?.join('×') || '?'}`);
        const painted = Array.isArray(state.shellBox) && state.shellBox[0] > 800 && state.shellBox[1] > 500;
        const ok = state.bootHidden === true && state.bootDisplay === 'none'
          && state.shellDisplay !== 'none' && painted && !state.fatal;
        console.log(ok ? '\n✓ 启动屏确实消失了，主界面铺开并且有内容' : '\n✗ 有问题（见上面几行）');
        if (!ok) process.exitCode = 1;
      } else {
        console.log('  （没读到运行状态，页面可能没跑起来）');
        process.exitCode = 1;
      }
      console.log(`\n浏览器：${browser}`);
    } finally {
      server.close();
    }
  }).catch((err) => {
    console.error('预览失败：', err.message);
    process.exitCode = 2;
  });
}

main();
