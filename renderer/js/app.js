/**
 * 渲染层入口。
 *
 * 职责只有「把状态摆到界面上 + 把用户动作送到主进程」：
 *   config → 顶栏/输入栏；projects → 侧栏；kernel 事件 → 对话区；
 *   assets:scan → 资产栏。
 * 具体的画法都拆在 ui/*.js 里，这里只做编排。
 */
import { call, toast } from './api.js';
import { el, clear } from './lib/dom.js';
import { ChatView } from './ui/chat.js';
import { Composer } from './ui/composer.js';
import { AssetsPanel } from './ui/assets.js';
import { NewProjectModal } from './ui/newproject.js';
import { Settings } from './ui/settings.js';
import { PlanModal } from './ui/plan.js';
import { Preview } from './ui/preview.js';
import { TextureWorkshop } from './ui/texture.js';
import { ModelWorkshop } from './ui/model.js';

const STARTERS = [
  '做一个会发光的魔法南瓜灯，右键朝面前发射火球，冷却 3 秒',
  '加一种叫「虚空水晶」的矿石，挖到会掉材料和经验',
  '做一个能自动收菜的稻草人，站到旁边就帮你收作物',
  '加一把会越打越快的剑，连击三次后附加点燃',
  '做一个可以把怪物变成友好小动物的糖果',
  '加一套旅行背包，按 B 打开 27 格存储',
];

const state = {
  cfg: null,
  meta: null,
  projects: [],
  project: null,
  busy: false,
  todos: [],
  uploaded: [],
};

const dom = {};
let chat;
let composer;
let assets;
let newModal;
let settings;
let planModal;
let preview;
let texShop;
let modelShop;

/* ------------------------------------------------------------ 启动 */

async function boot() {
  for (const id of ['boot', 'welcome', 'shell', 'welcomePath', 'welcomeSetup', 'projectList', 'projectEmpty',
    'pageTitle', 'targetPill', 'conversation', 'hero', 'starters', 'sidebar', 'newProject', 'themeToggle',
    'openSettings', 'openSettingsQuick', 'openTexturesQuick', 'openPaths', 'openHelp', 'bundleButton',
    'collapseSide', 'openSide', 'helpModal', 'openAssets', 'stopButton', 'newModal', 'settingsModal',
    'planModal', 'previewModal', 'toastStack', 'moreButton', 'textureModal',
    'openModelQuick', 'modelModal']) {
    dom[id] = document.getElementById(id);
  }

  const [cfgRes, metaRes] = await Promise.all([call(window.api.config.get), call(window.api.app.meta)]);
  state.cfg = cfgRes;
  state.meta = metaRes;
  dom.welcomePath.textContent = state.meta.paths.userData;

  document.documentElement.dataset.theme = state.cfg.ui?.theme === 'dark' ? 'dark' : 'light';
  applySidebarState(state.cfg.ui?.sidebarOpen !== false);

  buildViews();
  bindChrome();

  await refreshProjects();

  const hasKey = (state.cfg.llm.profiles || []).some((p) => p.hasKey);
  dom.boot.hidden = true;
  if (!hasKey) {
    dom.welcome.hidden = false;
    dom.welcomeSetup.addEventListener('click', () => settings.open('model'));
    return;
  }
  dom.shell.hidden = false;

  const lastId = state.cfg.paths?.lastProject;
  const target = state.projects.find((p) => p.id === lastId) || state.projects[0];
  if (target) await openProject(target.id);
  else renderStarters();
}

function buildViews() {
  chat = new ChatView({
    onArtifact: () => assets.refreshSoon(),
    onTodos: (items) => {
      state.todos = items;
      composer.setTodos(items);
    },
    onGoal: (text) => {
      dom.pageTitle.textContent = text.slice(0, 40) || '对话制作';
    },
  });
  // 历史回放时 todos 事件也要恢复经验条
  const originalTodos = chat.onTodos;
  chat.onTodos = (items) => {
    originalTodos(items);
    renderTodos(items);
  };

  composer = new Composer({
    onSend: send,
    onSteer: steer,
    onStop: stop,
    onAttach: attach,
    onTogglePlan: (on) => { state.cfg.ui.planMode = on; window.api.config.save(state.cfg); },
    onPickModel: pickModel,
    onManageModels: () => settings.open('model'),
  });

  assets = new AssetsPanel({
    onPreview: (file) => state.project && preview.open(state.project.id, file),
    onBundle: () => bundleAll(),
    onOpenFolder: (rel) => state.project && window.api.assets.openFolder(state.project.id, rel),
  });

  newModal = new NewProjectModal({ onCreate: createProject });
  settings = new Settings({
    onSaved: async (cfg) => {
      state.cfg = cfg;
      composer.setModelList(cfg.llm.profiles, cfg.llm.activeProfileId);
      composer.setModelLabel(activeModelLabel(cfg));
    },
    onProfilesChanged: (cfg) => {
      state.cfg = cfg;
      if (!dom.welcome.hidden) {
        dom.welcome.hidden = true;
        dom.shell.hidden = false;
        if (!state.project) renderStarters();
      }
    },
  });
  planModal = new PlanModal({ onConfirm: (text) => dispatchSend(text) });
  preview = new Preview({
    onSave: (file) => state.project && window.api.assets.saveAs(state.project.id, file.path)
      .then((r) => r && toast(`已保存到 ${r.file}`)),
  });

  texShop = new TextureWorkshop({
    getProject: () => state.project,
    onSaved: () => assets.reload(),
  });

  modelShop = new ModelWorkshop({
    getProject: () => state.project,
    onSaved: () => assets.reload(),
  });

  window.api.onKernelEvent(({ projectId, event }) => {
    if (projectId === '__toolchain__') return;
    if (!state.project || projectId !== state.project.id) return;
    if (event.type === 'tool' || event.type === 'tool_done' || event.type === 'artifact') assets.refreshSoon();
    if (event.type === 'build_done') {
      composer.setRunState(event.ok ? '编译通过' : '编译失败', event.ok ? 'ok' : 'err');
      assets.refreshSoon();
    }
    chat.apply(event);
    if (event.type === 'todos') composer.setTodos(event.items);
    if (event.type === 'usage') composer.setContext(event.ctx || 0);
    if (event.type === 'started') setBusy(true);
    if (event.type === 'run_end') {
      setBusy(false);
      if (event.how === 'done') composer.setRunState('完成', 'ok');
      else if (event.how === 'stopped') composer.setRunState('已停止');
      else if (event.how === 'failed') composer.setRunState('出错', 'err');
      assets.reload();
      refreshProjects();
    }
    if (event.type === 'failed') composer.setRunState('出错', 'err');
  });
}

function renderTodos(items) {
  composer.setTodos(items || []);
}

function bindChrome() {
  dom.newProject.addEventListener('click', () => newModal.open());
  dom.openSettings.addEventListener('click', () => settings.open());
  dom.openSettingsQuick.addEventListener('click', () => settings.open('model'));
  dom.openTexturesQuick.addEventListener('click', () => texShop.open());
  dom.openModelQuick.addEventListener('click', () => modelShop.open());
  dom.openPaths.addEventListener('click', () => window.api.app.openPath('projects'));
  dom.openHelp.addEventListener('click', () => { dom.helpModal.hidden = false; });
  for (const closer of dom.helpModal.querySelectorAll('[data-close]')) {
    closer.addEventListener('click', () => { dom.helpModal.hidden = true; });
  }
  dom.helpModal.addEventListener('click', (e) => { if (e.target === dom.helpModal) dom.helpModal.hidden = true; });

  dom.themeToggle.addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    state.cfg.ui.theme = next;
    await window.api.config.save(state.cfg);
  });

  dom.moreButton.addEventListener('click', (e) => {
    e.stopPropagation();
    openMoreMenu();
  });

  dom.collapseSide.addEventListener('click', () => {
    applySidebarState(false);
    state.cfg.ui.sidebarOpen = false;
    window.api.config.save(state.cfg);
  });
  dom.openSide.addEventListener('click', () => {
    applySidebarState(true);
    state.cfg.ui.sidebarOpen = true;
    window.api.config.save(state.cfg);
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newModal.open();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') {
      e.preventDefault();
      settings.open();
    }
  });
}

function applySidebarState(open) {
  dom.shell.classList.toggle('side-collapsed', !open);
  dom.openSide.hidden = open;
}

function renderStarters() {
  clear(dom.starters);
  for (const text of STARTERS) {
    const btn = el('button', 'starter', text);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      composer.draft(text);
    });
    dom.starters.appendChild(btn);
  }
  dom.hero.hidden = false;
}

/* ------------------------------------------------------------ 工程 */

async function refreshProjects() {
  const list = await call(window.api.project.list);
  state.projects = list;
  renderProjects();
  dom.projectEmpty.hidden = list.length > 0;
}

function renderProjects() {
  clear(dom.projectList);
  for (const project of state.projects) {
    const node = el('div', `project-item${state.project?.id === project.id ? ' on' : ''}`);
    const dot = el('span', `dot${project.status === 'running' ? ' running' : ''}`);
    const name = el('span', 'pname', project.name);
    const tag = el('span', 'ptag', project.loader ? `${project.loader}` : '');
    const rename = el('button', 'pmenu edit', '✎');
    rename.title = '改名';
    rename.addEventListener('click', async (e) => {
      e.stopPropagation();
      const next = window.prompt('新的名字', project.name);
      if (!next || next.trim() === project.name) return;
      try {
        await call(window.api.renameProject, project.id, next.trim());
        if (state.project?.id === project.id) {
          dom.pageTitle.textContent = next.trim();
          state.project.name = next.trim();
        }
        await refreshProjects();
        toast('改名好了');
      } catch (err) {
        toast(`改名失败：${err.message}`, 'err');
      }
    });
    const del = el('button', 'pmenu', '✕');
    del.title = '删除这个工程';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!window.confirm(`删除工程「${project.name}」？源码和记录都会一起删掉，不能恢复。`)) return;
      await call(window.api.project.remove, project.id);
      if (state.project?.id === project.id) {
        state.project = null;
        chat.reset();
        composer.setTodos([]);
        assets.setProject('');
        dom.pageTitle.textContent = '对话制作';
        dom.targetPill.hidden = true;
        renderStarters();
      }
      await refreshProjects();
      toast('已删除');
    });
    node.append(dot, name, tag, rename, del);
    node.addEventListener('click', () => openProject(project.id));
    dom.projectList.appendChild(node);
  }
}

async function openProject(id) {
  try {
    const data = await call(window.api.project.open, id);
    state.project = data.project;
    state.todos = data.project.todos || [];
    dom.hero.hidden = true;
    dom.pageTitle.textContent = data.project.title || data.project.name;
    dom.targetPill.hidden = false;
    dom.targetPill.textContent = `${data.project.meta?.loader || ''} ${data.project.meta?.mc || ''}`.trim();
    chat.replay(data.transcript || []);
    // 空会话的工程（刚建好还没说话、或者被清过记录）不该是一片空白：
    // 把那几句起始提示摆出来，顺手往这里点一下就能开始
    if (!(data.transcript || []).length) renderStarters();
    composer.setTodos(data.project.todos || []);
    assets.setProject(id);
    assets.reload();
    renderProjects();
    composer.focus();
    const status = await window.api.kernel.status(id);
    if (status.ok && status.data.running) {
      setBusy(true);
      composer.setRunState('正在后台跑', 'busy');
    } else {
      setBusy(false);
      composer.setRunState('空闲');
    }
  } catch (err) {
    // 打开失败不能只弹一句 toast 就完事：控制台要留下堆栈，自检和用户排查都靠它
    console.error('打开工程失败', err);
    toast(`打开工程失败：${err.message}`, 'err');
  }
}

async function createProject(payload) {
  const data = await call(window.api.project.create, payload);
  await refreshProjects();
  await openProject(data.project.id);
  toast('工程建好了，说想法吧', 'ok');
  if (state.pendingSend) {
    const text = state.pendingSend;
    state.pendingSend = '';
    dispatchSend(text);
  } else {
    composer.focus();
  }
}

/* ------------------------------------------------------------ 发送 / 停止 / 插话 */

async function send(text, { plan = false } = {}) {
  if (!state.project) {
    // 还没有工程：先把这句话留住，等用户选完版本建好工程再发出去
    state.pendingSend = text;
    toast('先选一个游戏版本，建好工程就会把你的想法发出去');
    await newModal.open();
    return;
  }
  if (plan) {
    planModal.open(text, state.project.id);
    return;
  }
  dispatchSend(text);
}

async function dispatchSend(text) {
  if (!state.project) { await newModal.open(); return; }
  const extra = await attachmentContext();
  const payload = extra ? `${text}${extra}` : text;
  dom.hero.hidden = true;
  // 用户气泡由内核的 user 事件来画（和回放走同一条路），这里不重复画一次
  setBusy(true);
  composer.setRunState('制作中', 'busy');
  try {
    await call(window.api.kernel.send, { projectId: state.project.id, text: payload });
  } catch (err) {
    toast(`发送失败：${err.message}`, 'err');
    setBusy(false);
  }
}

async function steer(text) {
  if (!state.project) return;
  try {
    const res = await window.api.kernel.steer(state.project.id, text);
    if (!res.ok) throw new Error(res.error);
    if (!res.data) toast('这句话没插进去，等在下一轮再说');
  } catch (err) {
    toast(`插话失败：${err.message}`, 'err');
  }
}

async function stop() {
  if (!state.project) return;
  // 先把界面从「忙碌」里放出来：内核那边可能要等当前工具收尾，
  // 但用户点完停止该立刻有反馈，不能盯着一个转圈等。
  setBusy(false);
  composer.setRunState('已停止');
  try {
    const res = await window.api.kernel.stop(state.project.id);
    if (res.ok && res.data && res.data.stopped === false) {
      toast('这一轮其实已经停了');
    } else {
      toast('已请求停止');
    }
  } catch (err) {
    toast(`停止失败：${err.message}`, 'err');
  }
}

function setBusy(busy) {
  state.busy = busy;
  composer.setBusy(busy);
  dom.stopButton.hidden = !busy;
}

async function attach() {
  if (!state.project) { toast('先打开或新建一个工程'); return; }
  const files = await call(window.api.uploads.pick, state.project.id);
  if (!files?.length) return;
  state.uploaded = files;
  composer.setFiles(files);
  toast(`已加入 ${files.length} 个参考文件`);
}

/** 把挂着的参考文件变成模型看得懂的文字（文本内联，图片只给路径）。 */
async function attachmentContext() {
  const files = state.uploaded || [];
  if (!files.length) return '';
  const parts = [];
  for (const file of files.slice(0, 4)) {
    const res = await window.api.uploads.read(state.project.id, file.path);
    if (res.ok && res.data?.content) {
      parts.push(`【附上的文件 ${file.name}】\n${res.data.content.slice(0, 4000)}`);
    } else {
      parts.push(`【附上的文件 ${file.name}】工程内路径 ${file.path}${res.data?.reason ? `（${res.data.reason}，没有内联内容）` : ''}`);
    }
  }
  state.uploaded = [];
  composer.setFiles([]);
  return `\n\n${parts.join('\n\n')}`;
}

/** 顶栏「⋯」：那些不常用但必须有入口的动作。 */
async function openMoreMenu() {
  document.querySelector('.more-menu')?.remove();
  const btn = dom.moreButton.getBoundingClientRect();
  const menu = el('div', 'model-menu more-menu');
  menu.style.position = 'fixed';
  menu.style.top = `${btn.bottom + 6}px`;
  menu.style.right = `${window.innerWidth - btn.right}px`;
  menu.style.left = 'auto';
  menu.style.width = '208px';

  const item = (label, fn, cls = '') => {
    const node = el('button', `model-opt ${cls}`.trim());
    node.type = 'button';
    node.style.textAlign = 'left';
    node.appendChild(el('b', null, label));
    node.addEventListener('click', () => { menu.remove(); fn(); });
    return node;
  };

  menu.appendChild(item('存一版快照', async () => {
    if (!state.project) { toast('先打开一个工程', 'err'); return; }
    const res = await window.api.versions.snapshot(state.project.id, '手动保存');
    if (res.ok) { toast('已存一版'); assets.reload(); } else toast(`失败：${res.error}`, 'err');
  }));
  menu.appendChild(item('另存为分支', async () => {
    if (!state.project) { toast('先打开一个工程', 'err'); return; }
    const name = window.prompt('新分支叫什么？', `${state.project.name} 分支`);
    if (!name) return;
    try {
      const res = await call(window.api.branch, state.project.id, name);
      await refreshProjects();
      await openProject(res.id);
      toast('分支建好了');
    } catch (err) {
      toast(`建分支失败：${err.message}`, 'err');
    }
  }));
  menu.appendChild(item('打开工程文件夹', () => {
    if (!state.project) return;
    window.api.assets.openFolder(state.project.id, '');
  }));
  menu.appendChild(item('贴图工坊', () => texShop.open()));
  menu.appendChild(item('建模工坊', () => modelShop.open()));
  menu.appendChild(item('清空对话记录', async () => {
    if (!state.project) return;
    if (!window.confirm('只会清掉聊天记录，工程文件不会动。继续？')) return;
    await window.api.project.clearTranscript(state.project.id);
    chat.reset();
    toast('对话记录已清空');
  }));

  document.body.appendChild(menu);
  setTimeout(() => {
    document.addEventListener('click', () => menu.remove(), { once: true });
  }, 0);
}

/* ------------------------------------------------------------ 模型 / 资产 */

function activeModelLabel(cfg) {
  const p = (cfg.llm.profiles || []).find((x) => x.id === cfg.llm.activeProfileId) || cfg.llm.profiles?.[0];
  return p ? (p.name || p.model || '模型') : '模型';
}

async function pickModel(profileId) {
  state.cfg.llm.activeProfileId = profileId;
  const res = await window.api.config.save(state.cfg);
  if (res.ok) {
    state.cfg = res.data;
    composer.setModelLabel(activeModelLabel(state.cfg));
    toast('已切换模型');
    if (state.project) await window.api.project.update(state.project.id, {});
  }
}

async function bundleAll() {
  if (!state.project) return;
  try {
    const res = await call(window.api.assets.bundle, state.project.id, { includeBuild: true });
    toast(`整包导出好了：${res.name}`, 'ok');
    const ask = window.confirm('整包已经放在工程 assets 目录。要现在打开它所在的文件夹吗？');
    if (ask) await window.api.app.revealFile(res.file);
    assets.reload();
  } catch (err) {
    toast(`导出失败：${err.message}`, 'err');
  }
}

/* 初始化配置里的下拉项 */
function initComposerModel() {
  composer.setModelList(state.cfg.llm.profiles, state.cfg.llm.activeProfileId);
  composer.setModelLabel(activeModelLabel(state.cfg));
  composer.planMode = !!state.cfg.ui?.planMode;
  document.getElementById('planSwitch').checked = composer.planMode;
  document.getElementById('planHint').textContent = composer.planMode ? '开启 · 先拆创意再开工' : '关闭 · 原话直接制作';
}

/**
 * 界面这一层永远不该有「一直转圈」的状态。
 *
 * 启动时任何一步 IPC 卡住（主进程那边某个 handler 没返回），启动屏就会一直盖着，
 * 用户看到的就是「卡在正在打开工作台」，而且没有任何线索。所以：
 *   · 超过 8 秒还没起来 → 先把界面放出来，把话写清楚；
 *   · 渲染层任何未捕获的异常 → 底部弹出红条，而不是悄悄什么都不发生。
 */
function bootWatchdog() {
  const limit = Number(window.__BOOT_WATCHDOG_MS) || 8000;
  const timer = setTimeout(() => {
    const boot = document.getElementById('boot');
    if (!boot || boot.hidden) return;
    console.warn('启动超时');
    boot.innerHTML = '<p>启动比预期慢，先把界面放出来了。</p>'
      + '<p class="hint">如果哪里不对，按 Ctrl+R 重新加载；还是不行就去「文件 → 打开日志」看原因。</p>';
    setTimeout(() => {
      boot.hidden = true;
      document.getElementById('shell').hidden = false;
    }, 2500);
  }, limit);
  window.addEventListener('mods:booted', () => clearTimeout(timer));
}

/** 未捕获的异常显示成一条可见的提示（用户截图就能带上原因）。 */
function reportFatal(message) {
  const bar = document.getElementById('fatalBar');
  if (!bar) return;
  bar.hidden = false;
  bar.textContent = `界面出错了：${String(message).slice(0, 300)}`;
}

window.addEventListener('error', (e) => reportFatal(e.message || '未知错误'));
window.addEventListener('unhandledrejection', (e) => reportFatal(e.reason?.message || String(e.reason || '未知错误')));

bootWatchdog();

boot().then(() => {
  // 用 window.Event 而不是裸 Event：自己新建的构造器浏览器里是同一个，但在测试环境里不是
  window.dispatchEvent(new window.Event('mods:booted'));
  if (state.cfg) {
    initComposerModel();
    composer.setTodos(state.todos);
  }
}).catch((err) => {
  document.getElementById('boot').innerHTML = `<p>启动失败：${err.message}</p>`
    + '<p class="hint">按 Ctrl+R 可以重试；多次失败请到「文件 → 打开日志」查看。</p>';
  console.error(err);
});
