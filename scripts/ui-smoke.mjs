/**
 * 渲染层无头冒烟测试（jsdom）。
 *
 *   node scripts/ui-smoke.mjs
 *
 * 它把 index.html 真的解析成 DOM，用一份假的 window.api 代替主进程，然后加载
 * renderer/js/app.js —— 相当于"打开这个程序"但不显示窗口。用来抓：
 *   · 元素 id 写错 / 找不到元素
 *   · 事件绑定顺序问题
 *   · 渲染函数里的运行时异常
 *   · 一条内核事件流能不能正确画成气泡/工具卡/待办条
 *
 * GUI 环境里跑不动 Electron 窗口时，这是验证界面逻辑最实在的办法。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
const dom = new JSDOM(html, {
  url: 'file://' + path.join(ROOT, 'renderer/index.html').replace(/\\/g, '/'),
  pretendToBeVisual: true,
  runScripts: 'outside-only',
});

const { window } = dom;
const { document } = window;

window.HTMLElement.prototype.scrollIntoView = () => {};

/* ------------------------------------------------------------ 假的主进程 */

const cfg = {
  version: 1,
  ui: { theme: 'light', sidebarOpen: true, planMode: false },
  llm: {
    activeProfileId: 'mock',
    crew: 'auto',
    profiles: [{
      id: 'mock', name: 'Mock 模型', kind: 'openai', baseURL: 'http://127.0.0.1:1/v1',
      apiKey: '••••1234', hasKey: true, model: 'mock-model', contextWindow: 128000,
      maxTokens: 4096, temperature: 0.3, reasoning: 'off', headers: {}, toolMode: 'native',
    }],
  },
  image: { enabled: false, kind: 'procedural', apiKey: '', hasKey: false },
  web: { enabled: false, provider: 'tavily', baseURL: '', apiKey: '', hasKey: false },
  toolchain: { javaPath: '', gradlePath: '', autoDownloadJdk: true, gradleVersion: '8.10.2', jdkRelease: 21 },
  build: { timeoutSeconds: 900, offline: false },
  kernel: { maxSteps: 160 },
  paths: { lastProject: 'p1' },
};

const projects = [{ id: 'p1', name: 'Magic Lantern', loader: 'fabric', mc: '1.21.1', status: 'idle', updatedAt: Date.now() }];

const transcript = [
  { type: 'user', text: '做一个魔法南瓜灯' },
  { type: 'started', at: Date.now() },
  { type: 'say_delta', text: '好，我先看一下' },
  { type: 'say', text: '好，我先看一下工程现状，然后写代码。' },
  { type: 'tool', id: 't1', name: 'ls', brief: '', at: Date.now() },
  { type: 'tool_done', id: 't1', name: 'ls', ok: true, summary: 'src/main/java/...' },
  { type: 'tool', id: 't2', name: 'write', brief: 'MagicLanternMod.java', at: Date.now() },
  { type: 'tool_done', id: 't2', name: 'write', ok: true, summary: '已创建 42 行' },
  { type: 'todos', items: [{ text: '写主类', done: true }, { text: '画贴图', done: false }] },
  { type: 'say', text: '```java\npublic class A {}\n```\n- 列表一项\n- 又一项' },
  { type: 'run_end', how: 'done', ms: 12345 },
];

let eventHandler = () => {};
const calls = [];
function ok(data) { return Promise.resolve({ ok: true, data }); }

const api = {
  config: {
    get: () => ok(cfg),
    save: (c) => { calls.push('config.save'); return ok(c); },
    presets: () => ok({ PRESETS: [{ id: 'openai', label: 'OpenAI', kind: 'openai', baseURL: '', model: '' }], IMAGE_PRESETS: [] }),
    testProfile: () => ok({ ok: true, ms: 12, reply: '可用' }),
  },
  targets: {
    families: () => ok([
      { family: '1.21.1', java: 21, readiness: 'verified', loaders: [{ loader: 'fabric', id: 'fabric-1.21.1', readiness: 'verified', java: 21 }] },
      { family: 'bedrock', java: 0, readiness: 'verified', loaders: [{ loader: 'bedrock', id: 'bedrock-addon', readiness: 'verified', java: 0 }] },
    ]),
    list: () => ok([]),
    java: () => ok(21),
  },
  project: {
    list: () => ok(projects),
    create: (p) => ok({ project: { id: 'p1', name: p.name, meta: { loader: 'fabric', mc: '1.21.1' }, target: {} } }),
    open: () => ok({
      project: { id: 'p1', name: 'Magic Lantern', meta: { loader: 'fabric', mc: '1.21.1', modid: 'magic_lantern' }, todos: [] },
      transcript,
      assets: { files: [], groups: [], total: 0 },
    }),
    update: () => ok({}),
    remove: () => ok(true),
    transcript: () => ok(transcript),
    clearTranscript: () => ok(true),
  },
  renameProject: (id, name) => {
    const p = projects.find((x) => x.id === id);
    if (p) p.name = name;
    calls.push(`project.renameProject:${name}`);
    return ok({ ...(p || {}), name });
  },
  kernel: {
    send: ({ text }) => { calls.push(`kernel.send:${text}`); return ok({ started: true }); },
    stop: () => ok(true),
    steer: () => ok(true),
    status: () => ok({ running: false }),
    plan: () => ok({ title: '方案', ideas: [{ id: 'a', name: '发光', summary: '会发光' }], build: '先做方块' }),
  },
  assets: {
    scan: () => ok({ files: [], groups: [], total: 0 }),
    read: () => ok({ content: '{}' }),
    bundle: () => ok({ name: 'a.zip', size: 100, file: 'C:/x/a.zip' }),
    saveAs: () => ok({ file: 'C:/x/a.png' }),
    openFolder: () => ok(true),
    openExternal: () => ok(true),
  },
  uploads: { pick: () => ok([{ name: 'ref.png', size: 10 }]) },
  versions: {
    list: () => ok([{ name: 'v1', label: '开工前', at: Date.now(), size: 2048, exists: true }]),
    snapshot: () => ok({ name: 'v2' }),
    restore: () => ok(true),
  },
  toolchain: {
    diagnose: () => ok({ java: null, gradle: null, platform: 'win32-x64', toolchainDir: 'C:/t' }),
    installJdk: () => ok({ version: 21 }),
    installGradle: () => ok({ home: 'C:/g' }),
  },
  build: { run: () => ok({ ok: true }) },
  tools: {
    texture: () => ok({ path: 'src/main/resources/assets/mymod/textures/item/t.png', meta: {} }),
    // 候选图：一张真的 1×1 PNG（透明），够让界面把 <img> 加载完
    textureVariants: (args) => ok({
      variants: Array.from({ length: Math.min(9, Number(args.count) || 4) }, (_, i) => ({
        seed: `0#${i}`,
        dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
      })),
    }),
    textureOptions: () => ok({
      patterns: [{ id: 'stone', name: '石头', kinds: ['block'] }, { id: 'planks', name: '木板', kinds: ['block'] }],
      shapes: [{ id: 'gem', name: '宝石', kinds: ['item'] }, { id: 'ingot', name: '锭', kinds: ['item'] }],
      palettes: [{ id: 'ruby', name: '红宝石', base: '#d94f6a', shade: '#7c1e33', light: '#ffb3c1' }],
    }),
    modelOptions: () => ok({
      shapes: [
        { id: 'cube_all', name: '六面同图', slots: ['all'], state: 'simple' },
        { id: 'cube_bottom_top', name: '上下不同', slots: ['top', 'bottom', 'side'], state: 'simple' },
        { id: 'stairs', name: '台阶', slots: ['bottom', 'top', 'side'], state: 'stairs' },
      ],
    }),
    model: (args) => ok({
      path: args.kind === 'bbmodel'
        ? `${args.name}.bbmodel`
        : `src/main/resources/assets/mymod/models/block/${args.name}.json`,
      files: [`src/main/resources/assets/mymod/models/block/${args.name}.json`],
      slots: { all: args.name },
      shape: args.shape || 'cube_all',
      missing: [],
      content: `生成整套「${args.name}」`,
      model: args.kind === 'bbmodel'
        ? { meta: { format_version: '4.10' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16] }] }
        : { parent: 'block/cube_all', textures: { all: 'mymod:block/x' } },
    }),
  },
  app: {
    meta: () => ok({ version: '1.0.0', electron: '33', platform: 'win32-x64', paths: { userData: 'C:/data', projects: 'C:/p', toolchain: 'C:/t', logs: 'C:/l' }, logFile: 'C:/l/app.log' }),
    openPath: () => ok(''),
    logTail: () => ok(''),
    revealFile: () => ok(true),
  },
  onKernelEvent: (fn) => { eventHandler = fn; return () => {}; },
};

window.api = api;
globalThis.window = window;
globalThis.document = document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.HTMLElement = window.HTMLElement;
globalThis.Node = window.Node;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.confirm = () => true;

/* ------------------------------------------------------------ 加载渲染层 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await import(new URL(`../renderer/js/app.js`, import.meta.url).href);
  await sleep(400);

  check('启动后隐藏 boot 屏', document.getElementById('boot').hidden === true);

  // 渲染层出错要看得见：不许悄悄什么都不发生
  const fatalBar = document.getElementById('fatalBar');
  check('页面里有错误条（默认藏着）', !!fatalBar && fatalBar.hidden === true);
  window.dispatchEvent(new window.ErrorEvent('error', { message: '测试用的异常' }));
  check('未捕获异常会显示出来',
    fatalBar.hidden === false && fatalBar.textContent.includes('测试用的异常'),
    fatalBar.textContent.slice(0, 40));
  fatalBar.hidden = true;
  check('主界面已显示', document.getElementById('shell').hidden === false);
  check('欢迎页未出现（已配 key）', document.getElementById('welcome').hidden === true);
  check('侧栏渲染出工程', document.querySelectorAll('.project-item').length === 1);

  // 侧栏列表项：改名 / 删除两个按钮都在，且改名后列表文字跟着变
  const item = document.querySelector('.project-item');
  const pname = () => document.querySelector('.project-item .pname')?.textContent || '';
  check('列表项有改名与删除按钮', item.querySelectorAll('.pmenu').length === 2,
    String(item.querySelectorAll('.pmenu').length));
  window.prompt = () => '改过的名字';
  item.querySelector('.pmenu.edit').click();
  await sleep(120);
  check('改名后列表里的名字变了', pname() === '改过的名字', pname() || '没变');
  check('模型标签已填', document.getElementById('modelLabel').textContent.includes('Mock'), document.getElementById('modelLabel').textContent);

  check('回放了用户气泡', document.querySelectorAll('.msg-user').length === 1);
  check('回放了 AI 正文', document.querySelectorAll('.msg-ai').length >= 2);
  check('回放了工具卡', document.querySelectorAll('.tool-row').length === 2);
  check('工具卡有成功状态', document.querySelectorAll('.tool-row.ok').length === 2);
  check('markdown 渲染出代码块', document.querySelectorAll('.msg-ai pre code').length === 1);
  check('markdown 渲染出列表', document.querySelectorAll('.msg-ai li').length === 2);
  check('待办条显示', document.getElementById('runBar').hidden === false);
  check('待办进度 1/2', document.getElementById('runLevel').textContent === '1/2', document.getElementById('runLevel').textContent);

  eventHandler({ projectId: 'p1', event: { type: 'started' } });
  check('运行中显示停止按钮', document.getElementById('stopButton').hidden === false);
  eventHandler({ projectId: 'p1', event: { type: 'say_delta', text: '正在写' } });
  eventHandler({ projectId: 'p1', event: { type: 'tool', id: 't3', name: 'mc_build', brief: 'gradle build' } });
  check('新的工具卡出现', document.querySelectorAll('.tool-row').length === 3, String(document.querySelectorAll('.tool-row').length));
  eventHandler({ projectId: 'p1', event: { type: 'tool_done', id: 't3', name: 'mc_build', ok: true, summary: '编译通过' } });
  eventHandler({ projectId: 'p1', event: { type: 'run_end', how: 'done', ms: 2000 } });
  check('结束后停止按钮隐藏', document.getElementById('stopButton').hidden === true);

  const input = document.getElementById('input');
  input.value = '再加个配方';
  document.getElementById('composer').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(80);
  check('发送走通了 IPC', calls.some((c) => c.startsWith('kernel.send:再加个配方')), calls.join(','));

  document.getElementById('newProject').click();
  await sleep(150);
  check('新建弹层打开', document.getElementById('newModal').hidden === false);
  check('版本列表已渲染', document.querySelectorAll('.version-pill').length === 2, String(document.querySelectorAll('.version-pill').length));
  check('加载器按钮已渲染', document.querySelectorAll('.loader-btn').length >= 1);
  document.querySelector('#newModal [data-close]').click();

  document.getElementById('openSettings').click();
  await sleep(150);
  check('设置弹层打开', document.getElementById('settingsModal').hidden === false);
  check('设置里有模型配置表单', document.querySelectorAll('#settingsBody input').length >= 3, String(document.querySelectorAll('#settingsBody input').length));
  document.querySelector('#settingsModal [data-close]').click();

  const before = document.documentElement.dataset.theme;
  document.getElementById('themeToggle').click();
  await sleep(40);
  check('主题切换生效', document.documentElement.dataset.theme !== before);

  document.getElementById('planSwitch').checked = true;
  document.getElementById('planSwitch').dispatchEvent(new window.Event('change'));
  check('AI 构建开关文案更新', document.getElementById('planHint').textContent.includes('开启'));

  // 顶栏「⋯」菜单
  document.getElementById('moreButton').click();
  await sleep(60);
  const menuItems = document.querySelectorAll('.more-menu .model-opt');
  check('更多菜单有入口', menuItems.length >= 4, String(menuItems.length));
  // 从菜单里打开贴图工坊
  menuItems[3].click();
  await sleep(80);
  check('贴图工坊打开', document.getElementById('textureModal').hidden === false);
  document.getElementById('texPrompt').value = '发光的红宝石';
  document.getElementById('texGo').click();
  await sleep(250);
  check('贴图工坊出图并写回路径', document.getElementById('texHint').textContent.includes('已保存'), document.getElementById('texHint').textContent);
  check('贴图工坊画布已渲染', !!document.querySelector('#texPreview canvas'));
  document.querySelector('#textureModal [data-close]').click();
} catch (err) {
  check('渲染层加载无异常', false, err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : String(err));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log(`失败项：${failed.map((f) => `${f.name}${f.extra ? `（${f.extra}）` : ''}`).join('、')}`);
  process.exitCode = 1;
}
// 渲染层里有 setInterval（进度卡计时），跑完主动退出
setTimeout(() => process.exit(failed.length ? 1 : 0), 50);
