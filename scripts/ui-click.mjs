/**
 * 把界面上的每一个按钮都点一遍（真实 Chromium，假的主进程）。
 *
 *   node scripts/ui-click.mjs
 *
 * 为什么要有这个：用户点「开始配置」没反应 —— 因为设置弹层的 z-index(80) 比欢迎页(90) 低，
 * 弹层其实打开了，只是被欢迎页盖住了。这种事在 jsdom 里永远发现不了（它不做布局），
 * 只有真浏览器算出来的 elementFromPoint 才说得清「你点到的到底是哪个元素」。
 *
 * 所以这里的每个断言都用 elementFromPoint 做命中测试，而不是只看「hidden 是不是 false」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, readReport, runBrowser, startStaticServer } from './lib/ui-harness.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/* ------------------------------------------------------------ 假的主进程 */

const STUB = `
(() => {
  const cfg = {
    version: 1,
    ui: { theme: 'light', sidebarOpen: true, planMode: false },
    llm: { activeProfileId: 'p0', crew: 'auto', profiles: [
      { id: 'p0', name: '本地示例', kind: 'openai', baseURL: 'http://127.0.0.1:1/v1', apiKey: '', hasKey: false,
        model: 'demo', contextWindow: 128000, maxTokens: 4096, temperature: 0.3, reasoning: 'off', headers: {}, toolMode: 'native' },
    ] },
    image: { enabled: false, kind: 'procedural', apiKey: '', hasKey: false },
    web: { enabled: false, provider: 'tavily', baseURL: '', apiKey: '', hasKey: false },
    toolchain: { javaPath: '', gradlePath: '', autoDownloadJdk: true, gradleVersion: '8.10.2', jdkRelease: 21 },
    build: { timeoutSeconds: 900, offline: false },
    kernel: { maxSteps: 160 },
    paths: { lastProject: null },
  };
  const projects = [];
  const log = { saved: 0, sends: [], stops: 0, openPaths: [], reveals: 0, bundle: 0, texture: 0, model: 0, modelArgs: null, snapshot: 0, restore: 0, clearTranscript: 0, events: 0, branches: 0, folders: 0 };
  let eventHandler = () => {};
  const ok = (data) => Promise.resolve({ ok: true, data });

  const transcript = [
    { type: 'user', text: '做一个魔法南瓜灯' },
    { type: 'started', at: Date.now() },
    { type: 'say', text: '好，我先看看工程结构。' },
    { type: 'tool', id: 't1', name: 'ls', brief: '', at: Date.now() },
    { type: 'tool_done', id: 't1', name: 'ls', ok: true, summary: 'src/main/java/…' },
    { type: 'todos', items: [{ text: '写主类', done: true }, { text: '加配方', done: false }] },
    { type: 'run_end', how: 'done', ms: 8000 },
  ];

  window.__log = log;
  window.__emit = (event) => { log.events += 1; eventHandler({ projectId: projects[0]?.id || 'p1', event }); };

  window.api = {
    config: {
      get: () => ok(JSON.parse(JSON.stringify(cfg))),
      save: (next) => {
        Object.assign(cfg, next);
        log.saved += 1;
        return ok(JSON.parse(JSON.stringify(cfg)));
      },
      presets: () => ok({
        PRESETS: [
          { id: 'deepseek', label: 'DeepSeek', kind: 'openai', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          { id: 'openai', label: 'OpenAI', kind: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o' },
          { id: 'claude', label: 'Claude', kind: 'anthropic', baseURL: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4' },
          { id: 'gemini', label: 'Gemini', kind: 'gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
        ],
        IMAGE_PRESETS: [{ id: 'openai', label: 'OpenAI Images', kind: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-image-1' }],
      }),
      testProfile: () => ok({ ok: true, ms: 12, reply: '可用' }),
    },
    targets: {
      families: () => ok([
        { family: '1.21.1', java: 21, readiness: 'verified', loaders: [{ loader: 'fabric', id: 'fabric-1.21.1', readiness: 'verified', java: 21 }, { loader: 'neoforge', id: 'neoforge-1.21.1', readiness: 'verified', java: 21 }] },
        { family: '1.20.1', java: 17, readiness: 'verified', loaders: [{ loader: 'fabric', id: 'fabric-1.20.1', readiness: 'verified', java: 17 }, { loader: 'forge', id: 'forge-1.20.1', readiness: 'verified', java: 17 }] },
        { family: 'bedrock', java: 0, readiness: 'verified', loaders: [{ loader: 'bedrock', id: 'bedrock-addon', readiness: 'verified', java: 0 }] },
      ]),
      list: () => ok([]),
      java: () => ok(21),
    },
    project: {
      list: () => ok(JSON.parse(JSON.stringify(projects))),
      create: (payload) => {
        const p = { id: 'p1', name: payload.name || '新工程', loader: payload.loader || 'fabric', mc: payload.mc || '1.21.1', status: 'idle', updatedAt: Date.now() };
        projects.push(p);
        return ok({ project: { id: p.id, name: p.name, title: p.name, meta: { loader: p.loader, mc: p.mc, modid: 'demo' }, todos: [], target: {} } });
      },
      open: (id) => ok({
        project: { id, name: projects[0]?.name || '工程', title: projects[0]?.name || '工程', meta: { loader: 'fabric', mc: '1.21.1', modid: 'demo' }, todos: [] },
        transcript,
        assets: { files: [], groups: [], total: 0 },
      }),
      update: () => ok({}),
      remove: (id) => { const i = projects.findIndex((x) => x.id === id); if (i >= 0) projects.splice(i, 1); return ok(true); },
      transcript: () => ok(transcript),
      clearTranscript: () => { log.clearTranscript += 1; return ok(true); },
    },
    renameProject: (id, name) => {
      const p = projects.find((x) => x.id === id);
      if (p) p.name = name;
      return ok({ ...(p || {}), name });
    },
    branch: (id, name) => {
      log.branches += 1;
      const p = { id: 'p2', name, loader: 'fabric', mc: '1.21.1', status: 'idle', updatedAt: Date.now() };
      projects.push(p);
      return ok(p);
    },
    kernel: {
      send: (payload) => { log.sends.push(payload.text); window.__emit({ type: 'started', at: Date.now() }); return ok({ started: true }); },
      stop: () => { log.stops += 1; return ok(true); },
      steer: () => ok(true),
      status: () => ok({ running: false }),
      plan: () => ok({ title: '方案', ideas: [{ id: 'a', name: '发光', summary: '会发光' }], build: '先做方块' }),
    },
    assets: {
      scan: () => ok({
        total: 3,
        groups: [{ id: 'texture', name: '贴图', count: 1 }, { id: 'code', name: '代码', count: 2 }],
        files: [
          { path: 'src/main/resources/assets/demo/textures/item/x.png', size: 2048, group: 'texture' },
          { path: 'src/main/java/com/example/demo/DemoMod.java', size: 1000, group: 'code' },
          { path: 'src/main/resources/fabric.mod.json', size: 500, group: 'code' },
        ],
      }),
      read: () => ok({ content: '{}' }),
      bundle: () => { log.bundle += 1; return ok({ name: 'a.zip', size: 100, file: 'C:/x/a.zip' }); },
      saveAs: () => ok({ file: 'C:/x/a.png' }),
      openFolder: (id, rel) => { log.folders += 1; return ok(true); },
      openExternal: () => ok(true),
    },
    uploads: {
      pick: () => ok([{ name: 'ref.png', size: 10, path: 'C:/x/ref.png' }]),
      read: () => ok({ content: 'base64:AAAA', name: 'ref.png', size: 10 }),
    },
    versions: {
      list: () => ok([{ name: 'before', label: '开工前', at: Date.now(), size: 2048, exists: true }]),
      snapshot: () => { log.snapshot += 1; return ok({ name: 'v2' }); },
      restore: () => { log.restore += 1; return ok(true); },
    },
    toolchain: { diagnose: () => ok({ java: null, gradle: null, platform: 'win32-x64', toolchainDir: 'C:/t' }), installJdk: () => ok({ version: 21 }), installGradle: () => ok({ home: 'C:/g' }) },
    build: { run: () => ok({ ok: true }) },
    tools: {
      texture: (args) => {
        log.texture += 1;
        log.textureArgs = args;
        return ok({ path: 'src/main/resources/assets/demo/textures/item/t.png' });
      },
      // 贴图工坊现在是「先出候选、挑一张再存」，所以候选接口也要有
      textureVariants: (args) => {
        log.variants = (log.variants || 0) + 1;
        log.variantArgs = args;
        return ok({
          variants: Array.from({ length: Math.min(9, Number(args.count) || 4) }, (_, i) => ({
            seed: '0#' + i,
            dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
          })),
        });
      },
      textureOptions: () => ok({
        patterns: [{ id: 'stone', name: '石头', kinds: ['block'] }, { id: 'planks', name: '木板', kinds: ['block'] }],
        shapes: [{ id: 'gem', name: '宝石', kinds: ['item'] }, { id: 'ingot', name: '锭', kinds: ['item'] }],
        palettes: [
          { id: 'ruby', name: '红宝石', base: '#d94f6a', shade: '#7c1e33', light: '#ffb3c1' },
          { id: 'gem', name: '宝石', base: '#4fe0d0', shade: '#1c8e86', light: '#c5fff8' },
        ],
      }),
      modelOptions: () => ok({
        shapes: [
          { id: 'cube_all', name: '六面同图', slots: ['all'], state: 'simple' },
          { id: 'cube_bottom_top', name: '上下不同', slots: ['top', 'bottom', 'side'], state: 'simple' },
        ],
      }),
      model: (args) => {
        log.model += 1;
        log.modelArgs = args;
        return ok({
          path: args.kind === 'bbmodel'
            ? args.name + '.bbmodel'
            : 'src/main/resources/assets/demo/models/block/' + args.name + '.json',
          files: ['src/main/resources/assets/demo/models/block/' + args.name + '.json'],
          slots: { all: args.name },
          shape: args.shape || 'cube_all',
          missing: [],
          content: '生成整套「' + args.name + '」',
          model: args.kind === 'bbmodel'
            ? { meta: { format_version: '4.10' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16] }] }
            : { parent: 'block/cube_all', textures: { all: 'demo:block/x' } },
        });
      },
    },
    app: {
      meta: () => ok({ version: '1.0.0', electron: '33', platform: 'win32-x64', paths: { userData: 'C:/data', projects: 'C:/p', toolchain: 'C:/t', logs: 'C:/l' }, logFile: 'C:/l/app.log' }),
      openPath: (which) => { log.openPaths.push(which); return ok(''); },
      logTail: () => ok(''),
      revealFile: () => { log.reveals += 1; return ok(true); },
    },
    onKernelEvent: (fn) => { eventHandler = fn; return () => {}; },
  };
})();
`;

/* ------------------------------------------------------------ 点一遍 */

const DRIVER = String.raw`
(async () => {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = [];
  const errors = [];
  window.addEventListener('error', (e) => errors.push((e.message || '') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0)));
  window.addEventListener('unhandledrejection', (e) => errors.push('Promise: ' + ((e.reason && e.reason.message) || e.reason)));
  const add = (name, ok, detail = '') => report.push({ name, ok: !!ok, detail: String(detail) });

  // 无头浏览器里 alert/confirm/prompt 会真的把页面卡住等人点，
  // 所以在第一行就把它们换掉：想测什么回答，改 dialogs 就行。
  const dialogs = { confirm: true, prompt: '新名字' };
  window.confirm = () => dialogs.confirm;
  window.prompt = () => dialogs.prompt;
  window.alert = () => {};

  const box = (el) => el && el.getBoundingClientRect();
  const visible = (el) => {
    if (!el) return false;
    const s = getComputedStyle(el);
    // 不看 opacity：无头浏览器的虚拟时钟下 CSS 动画可能停在起始帧（opacity:0），
    // 那会把「开着的弹层」误判成「没开」。这个程序里藏东西一律靠 hidden，不用 opacity。
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // 真正的命中测试：屏幕中心那一点，点下去命中的到底是谁
  const topAt = (el) => {
    if (!visible(el)) return '不可见';
    const r = el.getBoundingClientRect();
    const node = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + 12, r.top + r.height / 2));
    if (!node) return '画面外';
    return (node.id ? '#' + node.id : '') + (typeof node.className === 'string' ? '.' + node.className.trim().replace(/\s+/g, '.') : '');
  };
  const hit = (el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    const node = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + 12, r.top + r.height / 2));
    return !!node && (node === el || el.contains(node));
  };
  const click = (elOrId) => {
    const el = typeof elOrId === 'string' ? $(elOrId) : elOrId;
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  };
  const waitFor = async (fn, ms = 2000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(40); }
    return false;
  };
  // 排查用：一个元素当前到底什么状态
  const diag = (el) => {
    if (!el) return '元素不存在';
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const parentHidden = (() => {
      let p = el;
      while (p && p !== document.body) {
        if (p.hidden) return '祖先 ' + (p.id || p.className) + ' 带 hidden';
        p = p.parentElement;
      }
      return '';
    })();
    return 'hidden=' + el.hidden + ' display=' + s.display + ' z=' + s.zIndex
      + ' rect=' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + parentHidden;
  };

  // 等首屏跑完
  await waitFor(() => $('boot') && $('boot').hidden, 8000);

  /* ---------------- 欢迎页 ---------------- */
  add('第一屏是欢迎页（还没配 key）', visible($('welcome')) && !visible($('shell')));
  add('欢迎页显示数据目录', ($('welcomePath').textContent || '').includes('C:/data'), $('welcomePath').textContent);

  click('welcomeSetup');
  const settingsUp = await waitFor(() => visible($('settingsModal')));
  add('点「开始配置」弹出设置', settingsUp);
  add('设置弹层在欢迎页之上（点得到）', hit($('settingsModal')) || hit($('settingsBody')), '当前最上层：' + topAt($('settingsModal')));
  const modelTabReady = await waitFor(() => ($('settingsBody').textContent || '').trim().length > 10, 3000);
  add('设置里读到了配置并画出模型页', modelTabReady, ($('settingsBody').textContent || '').slice(0, 40).replace(/\s+/g, ' '));

  /* ---------------- 设置里的四个 tab ---------------- */
  const tabs = [...document.querySelectorAll('#settingsModal .tab')];
  add('设置里有分页标签', tabs.length >= 4, tabs.map((t) => t.dataset.tab).join(','));
  for (const tab of tabs) {
    click(tab);
    const label = (tab.textContent || '').trim();
    const drawn = await waitFor(() => ($('settingsBody').textContent || '').trim().length > 10, 2000);
    const body = $('settingsBody').textContent || '';
    add('分页「' + label + '」有内容', drawn, body.slice(0, 24).replace(/\s+/g, ' '));
  }

  // 回到模型页，填一个 key 然后保存
  click(tabs.find((t) => t.dataset.tab === 'model'));
  await sleep(150);
  const keyInput = [...document.querySelectorAll('#settingsBody input')].find((i) => /key/i.test(i.placeholder || '') || i.type === 'password');
  if (keyInput) {
    keyInput.value = 'sk-test-123';
    keyInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  add('模型页有填 key 的输入框', !!keyInput);
  click('settingsSave');
  const saved = await waitFor(() => window.__log.saved > 0, 2500);
  add('点保存真的写了配置', saved, 'save 次数 ' + window.__log.saved);
  const modalClosed = await waitFor(() => !visible($('settingsModal')), 1500);
  add('保存后弹层关闭', modalClosed, diag($('settingsModal')));
  const intoShell = await waitFor(() => visible($('shell')), 2500);
  add('配好之后进到主界面', intoShell);

  /* ---------------- 新建工程 ---------------- */
  click('newProject');
  const newUp = await waitFor(() => visible($('newModal')));
  add('点「新工程」弹出新建弹层', newUp, diag($('newModal')));
  add('新建弹层在最上层（点得到）', hit($('newModal')) || hit($('versionGrid')), diag($('newModal')));
  add('版本矩阵渲染出来了', $('versionGrid').children.length >= 3, $('versionGrid').children.length + ' 个版本');
  add('加载器按钮渲染出来了', $('loaderRow').children.length >= 1, $('loaderRow').children.length + ' 个加载器');

  const nameInput = $('newName');
  if (nameInput) {
    nameInput.value = '魔法南瓜灯';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  click('newGo');
  const created = await waitFor(() => document.querySelectorAll('.project-item').length > 0, 3000);
  add('创建工程后侧栏出现这个工程', created);
  add('新建弹层已关闭', !visible($('newModal')));

  /* ---------------- 主界面控件 ---------------- */
  add('标题显示工程名', ($('pageTitle').textContent || '').includes('魔法南瓜灯'), $('pageTitle').textContent);

  // 输入并发送
  const input = $('input');
  input.value = '给南瓜灯加个发光效果';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(80);
  add('输入框有内容时发送键可点', visible($('sendButton')));
  click('sendButton');
  const sent = await waitFor(() => window.__log.sends.length > 0, 2500);
  add('点发送把话交给内核', sent, window.__log.sends[0] || '');
  add('发送后进入忙碌态（停止键出现）', await waitFor(() => visible($('stopButton')), 1500));
  click('stopButton');
  add('点停止会叫停内核', window.__log.stops > 0, 'stop 次数 ' + window.__log.stops);

  // 计划模式
  const planSwitch = $('planSwitch');
  if (planSwitch) { planSwitch.checked = true; planSwitch.dispatchEvent(new Event('change', { bubbles: true })); }
  await sleep(120);
  add('切换计划模式会存进配置', await waitFor(() => window.__log.saved >= 2, 1500), 'save 次数 ' + window.__log.saved);

  // 模型菜单
  click('modelTrigger');
  const menuUp = await waitFor(() => visible($('modelMenu')), 1500);
  add('点模型名字弹出模型菜单', menuUp);
  add('模型菜单在最上层（点得到）', hit($('modelMenu')), '被 ' + topAt($('modelMenu')) + ' 挡住 / ' + diag($('modelMenu')));
  add('菜单里列出了配置过的模型', ($('modelMenu').textContent || '').includes('本地示例'), ($('modelMenu').textContent || '').slice(0, 30));
  document.body.click();
  await sleep(120);

  // 帮助弹层
  click('openHelp');
  add('点帮助打开说明弹层', await waitFor(() => visible($('helpModal')), 1500),
    diag($('helpModal')) + ' / 按钮=' + diag($('openHelp')));
  add('帮助弹层在最上层', hit($('helpModal')));
  const helpClose = document.querySelector('#helpModal [data-close]');
  if (helpClose) click(helpClose);
  add('帮助弹层能关掉', await waitFor(() => !visible($('helpModal')), 1500));

  // 贴图工坊
  click('openTexturesQuick');
  const texUp = await waitFor(() => visible($('textureModal')), 2000);
  add('点贴图工坊弹出窗口', texUp);
  add('贴图窗口在最上层（点得到）', hit($('textureModal')) || hit($('texPrompt')));
  const texPrompt = $('texPrompt');
  if (texPrompt) {
    texPrompt.value = '一颗红宝石';
    texPrompt.dispatchEvent(new Event('input', { bubbles: true }));
  }
  add('打完字等一会儿自己出候选（不用先点按钮）',
    await waitFor(() => document.querySelectorAll('#texVariants .variant').length > 0, 3000),
    document.querySelectorAll('#texVariants .variant').length + ' 张');
  click('texGo');
  add('点保存会先出一批候选、再调贴图工具',
    await waitFor(() => window.__log.texture > 0, 3000),
    '候选 ' + (window.__log.variants || 0) + ' 批 · 落盘 ' + window.__log.texture + ' 次');
  add('候选图铺进了面板', document.querySelectorAll('#texVariants .variant').length > 0,
    String(document.querySelectorAll('#texVariants .variant').length));
  // 保存是异步的，等它落完盘再点「换一批」，否则会被 busy 挡掉
  await waitFor(() => !$('texGo').disabled, 3000);
  const variantsBefore = window.__log.variants || 0;
  click('texShuffle');
  add('「换一批」会再画一批', await waitFor(() => (window.__log.variants || 0) > variantsBefore, 2500),
    variantsBefore + ' → ' + (window.__log.variants || 0));
  add('色板下拉里列了色板', $('texPalette').options.length >= 3, $('texPalette').options.length + ' 项');
  // 等上一批画完：画图期间按钮是禁用的，这时候换色板会被 busy 挡掉
  await waitFor(() => !$('texShuffle').disabled, 3000);
  const variantsBeforePalette = window.__log.variants || 0;
  $('texPalette').value = 'ruby';
  $('texPalette').dispatchEvent(new Event('change', { bubbles: true }));
  add('换色板会重画一批', await waitFor(() => (window.__log.variants || 0) > variantsBeforePalette, 2500),
    variantsBeforePalette + ' → ' + (window.__log.variants || 0));
  add('换色板时把色板传下去了', window.__log.variantArgs && window.__log.variantArgs.palette === 'ruby',
    String(window.__log.variantArgs && window.__log.variantArgs.palette));
  const zoomBtns = $('texZoom').children.length;
  add('预览倍数按钮有几个', zoomBtns >= 4, zoomBtns + ' 个');
  const previewBefore = document.querySelector('#texPreview canvas');
  const wBefore = previewBefore ? previewBefore.getBoundingClientRect().width : 0;
  for (const btn of $('texZoom').children) {
    if (btn.dataset.zoom === '2') btn.click();
  }
  await sleep(120);
  const previewAfter = document.querySelector('#texPreview canvas');
  const wAfter = previewAfter ? previewAfter.getBoundingClientRect().width : 0;
  add('点 2× 后预览变小了（换倍数真的生效）', wBefore > 0 && wAfter > 0 && wAfter < wBefore, wBefore + ' → ' + wAfter);
  add('3×3 平铺小图画了东西', (() => {
    const c = $('texTiled');
    if (!c) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let painted = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted += 1;
    return painted > 0;
  })(), '平铺画布');
  const texClose = document.querySelector('#textureModal [data-close]');
  if (texClose) click(texClose);

  // 建模工坊
  click('openModelQuick');
  const modelUp = await waitFor(() => visible($('modelModal')), 2000);
  add('点建模工坊弹出窗口', modelUp, diag($('modelModal')));
  add('建模窗口在最上层（点得到）', hit($('modelModal')) || hit($('modelName')));
  const modelName = $('modelName');
  if (modelName) {
    modelName.value = 'Ruby Block!';
    modelName.dispatchEvent(new Event('input', { bubbles: true }));
  }
  click('modelGo');
  add('点生成会调建模工具', await waitFor(() => window.__log.model > 0, 2500), '调用 ' + window.__log.model + ' 次');
  add('名字会被规整成游戏认的写法', window.__log.modelArgs && window.__log.modelArgs.name === 'rubyblock',
    window.__log.modelArgs ? window.__log.modelArgs.name : '(没调)');
  add('默认按「一整套方块」生成', window.__log.modelArgs && window.__log.modelArgs.kind === 'set', String(window.__log.modelArgs && window.__log.modelArgs.kind));
  add('生成后列了写出的文件',
    await waitFor(() => ($('modelFiles').textContent || '').includes('.json'), 2000),
    ($('modelFiles').textContent || '').slice(0, 40));
  add('生成的模型能画出来', !!document.querySelector('#modelPreview canvas, #modelPreview pre'));
  const modelClose = document.querySelector('#modelModal [data-close]');
  if (modelClose) click(modelClose);
  add('建模窗口能关掉', await waitFor(() => !visible($('modelModal')), 1500));

  // 资产栏
  click('openAssets');
  await sleep(200);
  add('资产栏能展开（看到文件）', visible($('assetsPanel')), ($('assetContent').textContent || '').slice(0, 30));
  const assetText = $('assetContent').textContent || '';
  add('资产栏按分组列出产物', /贴图/.test(assetText) && /代码/.test(assetText), assetText.slice(0, 40).replace(/\s+/g, ' '));
  add('资产栏没有出现 undefined 这种残字', !/undefined|NaN/.test(assetText), assetText.slice(0, 60).replace(/\s+/g, ' '));

  // 点一个产物 → 预览
  const firstTile = document.querySelector('#assetContent .asset-tile');
  if (firstTile) click(firstTile);
  const previewUp = await waitFor(() => visible($('previewModal')), 2000);
  add('点产物能打开预览', previewUp);
  add('预览里显示文件路径', ($('previewMeta').textContent || '').length > 0, $('previewMeta').textContent);
  const previewClose = document.querySelector('#previewModal [data-close]');
  if (previewClose) click(previewClose);
  await sleep(150);

  // 下载整包
  click('bundleButton');
  add('点「下载整包」会打包', await waitFor(() => window.__log.bundle > 0, 2500), '打包 ' + window.__log.bundle + ' 次');
  await sleep(200);
  // 打包完会问「要不要打开文件夹」，confirm 已经换成 true
  add('打完包会顺手打开文件夹', window.__log.reveals > 0, 'revealFile ' + window.__log.reveals + ' 次');

  // 历史版本：存一版 + 恢复
  const snapshotBtn = [...document.querySelectorAll('#assetContent .chip')].find((b) => b.textContent.includes('存一版'));
  if (snapshotBtn) click(snapshotBtn);
  add('点「存一版」会存快照', await waitFor(() => window.__log.snapshot > 0, 2500), '快照 ' + window.__log.snapshot + ' 次');
  await waitFor(() => [...document.querySelectorAll('#assetContent .chip')].some((b) => b.textContent.includes('恢复')), 2500);
  const restoreBtn = [...document.querySelectorAll('#assetContent .chip')].find((b) => b.textContent.includes('恢复'));
  add('历史版本列出来了，带恢复按钮', !!restoreBtn);
  if (restoreBtn) click(restoreBtn);
  add('点恢复会退回到那一版', await waitFor(() => window.__log.restore > 0, 2500), '恢复 ' + window.__log.restore + ' 次');

  // 附件
  click('attachButton');
  add('点附件按钮会挑选文件', await waitFor(() => visible($('fileChips')), 2000),
    ($('fileChips').textContent || '').slice(0, 30));

  /* ---------------- 内核事件流：界面要跟着动 ---------------- */
  const toolRowsBefore = document.querySelectorAll('.tool-row, .tool-card, [class*="tool"]').length;
  const convoBefore = ($('conversation').textContent || '').length;
  window.__emit({ type: 'say_delta', text: '正在写' });
  window.__emit({ type: 'say', text: '主类写好了，接着加配方。' });
  window.__emit({ type: 'tool', id: 'k1', name: 'write', brief: 'DemoMod.java', at: Date.now() });
  window.__emit({ type: 'tool_done', id: 'k1', name: 'write', ok: true, summary: '已创建 42 行' });
  window.__emit({ type: 'todos', items: [{ text: '写主类', done: true }, { text: '加配方', done: false }] });
  window.__emit({ type: 'artifact', kind: 'texture', path: 'src/main/resources/assets/demo/textures/item/x.png' });
  await sleep(250);
  const convo = $('conversation').textContent || '';
  add('AI 说的话显示在对话里', convo.includes('主类写好了'),
    '事件收到 ' + window.__log.events + ' 条，正文 ' + convoBefore + ' → ' + convo.length + ' 字 ｜ ' + convo.slice(-40));
  add('工具调用显示成卡片', document.querySelectorAll('.tool-row, .tool-card').length > toolRowsBefore,
    document.querySelectorAll('.tool-row, .tool-card').length + ' 张');
  add('待办清单更新到经验条', ($('runBar').hidden === false) && ($('runList').textContent || '').includes('加配方'),
    $('runList').textContent || '');

  window.__emit({ type: 'build_done', ok: true });
  await sleep(200);
  add('编译结果反映到状态条', ($('runState').textContent || '').includes('编译'), $('runState').textContent);
  window.__emit({ type: 'run_end', how: 'done', ms: 5000 });
  await sleep(150);

  /* ---------------- 计划模式：先出方案再开工 ---------------- */
  if (planSwitch) { planSwitch.checked = true; planSwitch.dispatchEvent(new Event('change', { bubbles: true })); }
  await sleep(150);
  input.value = '做个会发光的南瓜灯';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const sendsBeforePlan = window.__log.sends.length;
  click('sendButton');
  const planUp = await waitFor(() => visible($('planModal')), 3000);
  add('开了计划模式后先弹方案', planUp);
  add('方案里列出了创意', ($('planBody').textContent || '').includes('发光'), ($('planBody').textContent || '').slice(0, 30));
  add('方案弹层在最上层（点得到）', hit($('planModal')) || hit($('planGo')));
  if (planUp) {
    click('planGo');
    add('点「按这些开工」就把话发出去', await waitFor(() => window.__log.sends.length > sendsBeforePlan, 3000),
      '共发送 ' + window.__log.sends.length + ' 次');
  }
  if (planSwitch) { planSwitch.checked = false; planSwitch.dispatchEvent(new Event('change', { bubbles: true })); }

  /* ---------------- 新建工程：不让空名字混过去 ---------------- */
  click('newProject');
  await waitFor(() => visible($('newModal')), 2000);
  await waitFor(() => $('versionGrid').children.length > 0, 2000);
  const nameEl = $('newName');
  nameEl.value = '';
  nameEl.dispatchEvent(new Event('input', { bubbles: true }));
  const countBefore = document.querySelectorAll('.project-item').length;
  click('newGo');
  await sleep(400);
  add('名字空着不让建工程', document.querySelectorAll('.project-item').length === countBefore,
    '提示：' + ($('newHint').textContent || '（没有提示 —— 这就是问题）'));
  add('名字空着时会说清楚卡在哪', /名字/.test($('newHint').textContent || ''), $('newHint').textContent);
  nameEl.value = '第二个工程';
  nameEl.dispatchEvent(new Event('input', { bubbles: true }));
  add('填了名字就能填 modid', ($('newModid').value || '').length > 0, $('newModid').value);
  const closeNew0 = document.querySelector('#newModal [data-close]');
  if (closeNew0) click(closeNew0);
  await sleep(200);

  /* ---------------- 设置里的真操作 ---------------- */
  click('openSettings');
  await waitFor(() => visible($('settingsModal')) && ($('settingsBody').textContent || '').length > 10, 3000);
  const presetChip = [...document.querySelectorAll('#settingsBody .chip')].find((b) => b.textContent.includes('DeepSeek'));
  const cardsBefore = document.querySelectorAll('#settingsBody .profile-card').length;
  if (presetChip) click(presetChip);
  await sleep(250);
  add('点预设能加一套模型配置',
    document.querySelectorAll('#settingsBody .profile-card').length > cardsBefore,
    cardsBefore + ' → ' + document.querySelectorAll('#settingsBody .profile-card').length);

  const testBtn = [...document.querySelectorAll('#settingsBody button')].find((b) => /测试/.test(b.textContent));
  if (testBtn) click(testBtn);
  add('「测试连接」有回音', await waitFor(() => /连通|失败/.test($('toastStack').textContent || ''), 2500),
    ($('toastStack').textContent || '').slice(0, 40));

  // 工具链页：没装 JDK 时应该有下载入口
  const tcTab = tabs.find((t) => t.dataset.tab === 'toolchain');
  if (tcTab) click(tcTab);
  await sleep(250);
  const jdkBtn = [...document.querySelectorAll('#settingsBody button')].find((b) => /JDK/.test(b.textContent));
  add('工具链页给出了下载 JDK 的入口', !!jdkBtn, jdkBtn ? jdkBtn.textContent.trim() : '没有');
  const closeSettings = document.querySelector('#settingsModal [data-close]');
  if (closeSettings) click(closeSettings);
  await sleep(200);

  // 主题
  const before = document.documentElement.dataset.theme;
  click('themeToggle');
  await sleep(250);
  add('切主题真的换了 data-theme', document.documentElement.dataset.theme !== before,
    before + ' → ' + document.documentElement.dataset.theme);

  // 侧栏折叠
  click('collapseSide');
  await sleep(250);
  add('侧栏能折叠', $('shell').classList.contains('side-collapsed'));
  click('openSide');
  await sleep(250);
  add('侧栏能再展开', !$('shell').classList.contains('side-collapsed'));

  // 改名
  dialogs.prompt = '南瓜灯 2 号';
  const editBtn = document.querySelector('.project-item .pmenu.edit');
  if (editBtn) click(editBtn);
  add('工程改名生效', await waitFor(() => document.querySelectorAll('.project-item').length
    && (document.querySelector('.project-item').textContent || '').includes('南瓜灯 2 号'), 2500),
    (document.querySelector('.project-item') || {}).textContent || '');

  // ⋯ 菜单：五个动作逐个点
  const openMore = async () => {
    click('moreButton');
    return waitFor(() => !!document.querySelector('.more-menu'), 1500);
  };
  const moreItem = (label) => [...document.querySelectorAll('.more-menu .model-opt')]
    .find((b) => (b.textContent || '').includes(label));

  add('「⋯」菜单能弹出', await openMore());
  add('「⋯」菜单在最上层', hit(document.querySelector('.more-menu')), '被 ' + topAt(document.querySelector('.more-menu')) + ' 挡住');
  add('「⋯」菜单有五个动作', document.querySelectorAll('.more-menu .model-opt').length >= 5,
    document.querySelectorAll('.more-menu .model-opt').length + ' 个');

  await openMore();
  const snapItem = moreItem('存一版快照');
  if (snapItem) click(snapItem);
  add('「⋯」里的存快照能用', await waitFor(() => window.__log.snapshot > 0, 2500), '快照 ' + window.__log.snapshot + ' 次');
  await sleep(150);

  await openMore();
  const branchItem = moreItem('另存为分支');
  dialogs.prompt = '魔法分支';
  if (branchItem) click(branchItem);
  add('「⋯」里的另存为分支能用', await waitFor(() => window.__log.branches > 0, 3000),
    '分支 ' + window.__log.branches + ' 次，侧栏 ' + document.querySelectorAll('.project-item').length + ' 个工程');
  await sleep(200);

  await openMore();
  const folderItem = moreItem('打开工程文件夹');
  if (folderItem) click(folderItem);
  add('「⋯」里的打开工程文件夹能用', await waitFor(() => window.__log.folders > 0, 2000), '调用 ' + window.__log.folders + ' 次');
  await sleep(200);

  await openMore();
  const clearItem = moreItem('清空对话记录');
  if (clearItem) click(clearItem);
  add('「⋯」里的清空对话能用', await waitFor(() => window.__log.clearTranscript > 0, 2500),
    '清空 ' + window.__log.clearTranscript + ' 次');
  await sleep(200);

  // 删除工程
  const delBtn = document.querySelector('.project-item .pmenu:not(.edit)');
  if (delBtn) click(delBtn);
  add('删工程后侧栏少了这个工程', await waitFor(() => document.querySelectorAll('.project-item').length < 2, 3000),
    '还剩 ' + document.querySelectorAll('.project-item').length + ' 个');

  // 快捷键：Ctrl+N 新建
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
  add('Ctrl+N 能开新建弹层', await waitFor(() => visible($('newModal')), 1500), diag($('newModal')));
  const closeNew = document.querySelector('#newModal [data-close]');
  if (closeNew) click(closeNew);

  // 欢迎页的「打开数据目录」（主界面里的入口是 openPaths）
  click('openPaths');
  add('「打开数据目录」调到了主进程', await waitFor(() => window.__log.openPaths.length > 0, 1500),
    window.__log.openPaths.join(','));

  // 渲染层没有残留错误
  const fatal = $('fatalBar');
  add('全程没触发错误条', !fatal || fatal.hidden, (fatal ? fatal.textContent.slice(0, 80) : '') + (errors.length ? ' ｜ ' + errors.slice(0, 3).join(' ｜ ') : ''));

  const pre = document.createElement('pre');
  pre.id = 'report';
  pre.textContent = JSON.stringify(report);
  document.body.appendChild(pre);
  document.title = 'done';
})();
`;

function buildPage() {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  return html
    .replace('<script type="module"', `<script>${STUB}</script>\n  <script type="module"`)
    .replace('</body>', `<script>${DRIVER}</script>\n</body>`);
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('没找到 Edge / Chrome，跳过按钮走查。');
    return;
  }
  const { server, url } = await startStaticServer({
    root: path.join(ROOT, 'renderer'),
    pages: { '/_click.html': buildPage() },
  });

  try {
    const { stdout } = await runBrowser(browser, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--window-size=1480,940', '--virtual-time-budget=120000', '--dump-dom', url('/_click.html'),
    ], 240000);

    const report = readReport(stdout);
    if (!report) {
      console.error('没拿到结果 —— 页面可能在跑的时候就崩了。');
      fs.writeFileSync(path.join(ROOT, '.out/ui-click-dom.html'), stdout);
      console.error('原始 DOM 存在 .out/ui-click-dom.html');
      process.exitCode = 2;
      return;
    }
    let bad = 0;
    for (const item of report) {
      if (!item.ok) bad += 1;
      console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.detail ? `  — ${item.detail}` : ''}`);
    }
    console.log(`\n${report.length - bad}/${report.length} 通过`);
    if (bad) process.exitCode = 1;
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error('按钮走查崩了：', err);
  process.exitCode = 2;
});
