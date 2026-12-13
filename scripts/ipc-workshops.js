'use strict';
/**
 * IPC 层的两个工坊：界面按下去，主进程到底做了什么。
 *
 *   node scripts/ipc-workshops.js
 *
 * 前面几套测的是「工具本身」（scripts/pixel.js、scripts/model.js）。
 * 这里测的是**它们和界面之间的那层**：renderer 点「保存这张」时，
 * preload 把参数原样递进来，router 里的 handler 再把参数喂给工具 ——
 * 这一层最容易出的错是字段名对不上（shape 写成 form、seed 被吞掉、files 没回传），
 * 而工具本身全绿也照样发现不了。
 *
 * 所以这里不起 Electron：用一份假的 electron 模块把 ipcMain 接过来，
 * 直接调 router 注册的 handler。写的是临时目录，用完删掉。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-ipc-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

/* ------------------------------------------------------------ 假的 electron */

const handlers = new Map();
const fakeElectron = {
  app: {
    getPath: () => path.join(TMP, 'data'),
    getName: () => 'LunarLoom',
    getVersion: () => '0.0.0-test',
    isPackaged: false,
    on: () => {},
    whenReady: () => Promise.resolve(),
    quit: () => {},
  },
  ipcMain: {
    handle: (channel, fn) => { handlers.set(channel, fn); },
    on: () => {},
    removeHandler: () => {},
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  shell: { openPath: async () => '', openExternal: async () => {}, showItemInFolder: () => {} },
  BrowserWindow: class { constructor() {} static getAllWindows() { return []; } static fromWebContents() { return null; } },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
  nativeTheme: { shouldUseDarkColors: false, on: () => {} },
};
const electronPath = require.resolve('electron');
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: fakeElectron };

/** 调一个 handler，并把 {ok,data} / {ok:false,error} 拆开。 */
async function invoke(channel, payload) {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`没有注册 ${channel}`);
  const res = await fn({ sender: { send: () => {} } }, payload);
  if (res && res.ok === false) throw new Error(res.error);
  return res && res.data;
}

async function main() {
  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  // 先把 router 注册一遍（它会把所有 handler 挂到假 ipcMain 上）
  require(path.join(ROOT, 'electron/ipc/router')).register();

  const project = store.create({ name: '工坊 IPC', target: targets.BEDROCK, modid: 'rubymod' });
  const ws = dirs.projectWorkspace(project.id);

  /* ------------------------------------------------------ 选项 */
  const modelOptions = await invoke('tools:modelOptions');
  check('模型形态清单拿得到', (modelOptions.shapes || []).length >= 18, `${(modelOptions.shapes || []).length} 种`);
  const cubeTop = (modelOptions.shapes || []).find((s) => s.id === 'cube_bottom_top');
  check('形态带贴图槽信息（界面据此生成输入框）', !!cubeTop && cubeTop.slots.length === 3, JSON.stringify(cubeTop && cubeTop.slots));

  const texOptions = await invoke('tools:textureOptions');
  check('贴图图案清单拿得到', (texOptions.patterns || []).length >= 10, `${(texOptions.patterns || []).length} 种图案`);
  check('贴图形状清单拿得到', (texOptions.shapes || []).length >= 5, `${(texOptions.shapes || []).length} 种形状`);
  check('图案带「能用在哪些用途」', (texOptions.patterns || []).every((p) => Array.isArray(p.kinds) && p.kinds.length));
  check('色板清单拿得到', (texOptions.palettes || []).length >= 10, `${(texOptions.palettes || []).length} 套`);
  check('色板带三个色点（界面直接显示主色）',
    (texOptions.palettes || []).every((p) => /^#[0-9a-f]{6}$/i.test(p.base) && /^#[0-9a-f]{6}$/i.test(p.shade) && /^#[0-9a-f]{6}$/i.test(p.light)));

  /* ------------------------------------------------------ 候选 */
  const variants = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一颗发光的红宝石', kind: 'item',
    size: 16, count: 6, colors: 5, seedBase: 7,
  });
  check('一次给出 6 张候选', (variants.variants || []).length === 6, String((variants.variants || []).length));
  check('候选是能直接给 <img> 的 dataURL',
    (variants.variants || []).every((v) => /^data:image\/png;base64,/.test(v.dataURL)));
  const unique = new Set((variants.variants || []).map((v) => v.dataURL));
  check('6 张候选互不相同', unique.size === 6, `${unique.size} 种`);
  const firstPng = Buffer.from(variants.variants[0].dataURL.split(',')[1], 'base64');
  check('候选图是 16×16 PNG', firstPng.readUInt32BE(16) === 16 && firstPng.readUInt32BE(20) === 16);

  /* ------------------------------------------------------ 色板 */
  const autoVariant = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, count: 1, seedBase: 3,
  });
  const rubyVariant = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, count: 1, seedBase: 3, palette: 'ruby',
  });
  check('点名色板后颜色真的换了（石头提示词也能画成红色）',
    autoVariant.variants[0].dataURL !== rubyVariant.variants[0].dataURL);
  const rubyAgain = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, count: 1, seedBase: 3, palette: 'ruby',
  });
  check('同一套色板 + 同一颗种子 → 一模一样的图',
    rubyVariant.variants[0].dataURL === rubyAgain.variants[0].dataURL);

  const hexVariant = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, count: 1, seedBase: 3,
    palette: { base: '#00ff00', shade: '#004400', light: '#aaffaa' },
  });
  check('直接给三个颜色（{base,shade,light}）也认', hexVariant.variants[0].dataURL !== autoVariant.variants[0].dataURL);

  const badPalette = await invoke('tools:textureVariants', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, count: 1, seedBase: 3, palette: '根本没有这套',
  });
  check('色板 id 写错时退回自动，不报错也不画成黑的',
    badPalette.variants[0].dataURL === autoVariant.variants[0].dataURL);

  const savedPalette = await invoke('tools:texture', {
    projectId: project.id, prompt: '一块石头', kind: 'block', size: 16, seed: rubyVariant.variants[0].seed,
    palette: 'ruby', name: 'ruby_stone',
  });
  check('带色板落盘的图还是候选那一张',
    fs.readFileSync(path.join(ws, savedPalette.path)).equals(Buffer.from(rubyVariant.variants[0].dataURL.split(',')[1], 'base64')));
  check('meta 里记了用的是哪套色板', !!savedPalette.meta.palette && savedPalette.meta.palette.base === '#d94f6a',
    JSON.stringify(savedPalette.meta.palette));

  /* ------------------------------------------------------ 候选 = 成品 */
  const chosen = variants.variants[2];
  const saved = await invoke('tools:texture', {
    projectId: project.id, prompt: '一颗发光的红宝石', kind: 'item',
    size: 16, colors: 5, seed: chosen.seed, name: 'ruby',
  });
  check('挑中的那张能存进工程', /\.png$/.test(saved.path), saved.path);
  const savedBytes = fs.readFileSync(path.join(ws, saved.path));
  check('存下来的和候选**一字节不差**（同一颗种子）', savedBytes.equals(Buffer.from(chosen.dataURL.split(',')[1], 'base64')),
    `${savedBytes.length} 字节`);

  /* ------------------------------------------------------ 动画帧带 */
  const anim = await invoke('tools:texture', {
    projectId: project.id, prompt: '跳动的火苗', kind: 'item',
    size: 16, frames: 4, pingpong: true, name: 'flame',
  });
  const animPng = fs.readFileSync(path.join(ws, anim.path));
  check('动画帧带是竖排 4 帧', animPng.readUInt32BE(20) === 64, `高 ${animPng.readUInt32BE(20)}`);
  check('同时写了 .mcmeta', fs.existsSync(path.join(ws, anim.path.replace(/\.png$/, '.png.mcmeta'))));

  /* ------------------------------------------------------ 整套方块 */
  const bundle = await invoke('tools:model', {
    projectId: project.id, kind: 'set', name: 'ruby_block', shape: 'cube_all',
    paint: true, prompt: '红宝石方块', lang: true, langName: '红宝石方块',
  });
  const files = bundle.files || [];
  check('整套写出 6 个文件', files.length === 6, `${files.length} 个`);
  check('回传了预览用的模型 JSON', !!bundle.model && !!bundle.model.parent, bundle.model && bundle.model.parent);
  check('回传了槽位（界面据此找贴图）', !!bundle.slots && Object.keys(bundle.slots).length > 0, JSON.stringify(bundle.slots));
  check('没有缺图', (bundle.missing || []).length === 0, (bundle.missing || []).join(','));
  for (const rel of files) {
    if (!fs.existsSync(path.join(ws, rel))) {
      check(`文件都在：${rel}`, false);
    }
  }
  check('所有列出来的文件都真的落盘了', files.every((rel) => fs.existsSync(path.join(ws, rel))));

  /* ------------------------------------------------------ 形态参数透传 */
  const stairs = await invoke('tools:model', {
    projectId: project.id, kind: 'set', name: 'ruby_stairs', shape: 'stairs',
    textures: { top: 'ruby_block', bottom: 'ruby_block', side: 'ruby_block' }, lang: false,
  });
  check('形态和自定义贴图名被原样传下去', (stairs.shape === 'stairs') && stairs.slots.top === 'ruby_block',
    `${stairs.shape} / ${JSON.stringify(stairs.slots)}`);
  // 台阶只需要一个模型（靠 state 里的旋转做四向），所以是 状态 + 模型 + 物品 = 3
  check('台阶整套写了 3 个文件（状态 + 模型 + 物品模型）', (stairs.files || []).length === 3,
    String((stairs.files || []).length));

  /* ------------------------------------------------------ 自定义盒子 */
  const custom = await invoke('tools:model', {
    projectId: project.id, kind: 'elements', name: 'machine', texture: 'machine_side',
    boxes: [{ from: [0, 0, 0], to: [16, 8, 16] }],
  });
  const customJson = JSON.parse(fs.readFileSync(path.join(ws, custom.path), 'utf8'));
  check('自定义盒子模型写出了 elements', Array.isArray(customJson.elements) && customJson.elements.length === 1);
  check('自定义盒子模型不带 parent:null', !('parent' in customJson));

  /* ------------------------------------------------------ 坏参数 */
  let threw = '';
  try {
    await invoke('tools:texture', { projectId: 'p-不存在', prompt: 'x' });
  } catch (err) {
    threw = err.message;
  }
  check('工程不存在时给的是人话，不是堆栈', /工程不存在/.test(threw), threw);

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((f) => f.name).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('IPC 测有炸了：', err);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 2;
});
