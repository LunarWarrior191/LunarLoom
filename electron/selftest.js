'use strict';
/**
 * 界面自测：以 `electron . --self-test` 启动时，开一个隐藏窗口把渲染层真的跑一遍，
 * 用 executeJavaScript 检查关键 DOM 与 IPC 是否都活着，结果写成 JSON 再退出。
 *
 * 为什么需要它：渲染层是纯 ES module + preload 桥，语法错误和 CSP 问题在
 * 「主进程能启动」这一层是看不出来的。这个自测就是那种"人在旁边看一眼"的替代品。
 */
const fs = require('node:fs');
const path = require('node:path');

const CHECKS = [
  {
    name: 'preload 桥已注入',
    code: `typeof window.api === 'object' && typeof window.api.kernel.send === 'function'`,
  },
  {
    // 注意：不能只查 boot.hidden —— 那个属性早就 true 了，但 .boot 自己写了
    // display:flex，没有 [hidden]{display:none!important} 的话它照样盖在最上面。
    name: '启动屏真的没了（按计算样式判断）',
    code: `getComputedStyle(document.getElementById('boot')).display === 'none'`,
  },
  {
    name: '主界面真的显示出来了',
    code: `(() => {
      const shell = document.getElementById('shell');
      const welcome = document.getElementById('welcome');
      const shown = (el) => el && getComputedStyle(el).display !== 'none';
      return shown(shell) || shown(welcome);
    })()`,
  },
  {
    name: '主界面已显示（或有欢迎页）',
    code: `document.getElementById('shell').hidden === false || document.getElementById('welcome').hidden === false`,
  },
  {
    name: '侧栏渲染出工程或空提示',
    code: `document.querySelectorAll('.project-item').length > 0 || !document.getElementById('projectEmpty').hidden`,
  },
  {
    // 新装（没配 API）时界面停在欢迎页，输入框还没显示 —— 那时候该验的是欢迎页那只按钮
    name: '输入框可聚焦',
    code: `(() => {
      const welcome = document.getElementById('welcome');
      const target = welcome && !welcome.hidden ? document.getElementById('welcomeSetup') : document.getElementById('input');
      if (!target) return false;
      target.focus();
      return document.activeElement === target;
    })()`,
  },
  {
    name: '起始提示词已渲染',
    code: `(() => {
      const welcome = document.getElementById('welcome');
      if (welcome && !welcome.hidden) return document.querySelectorAll('.welcome-step').length >= 3;
      // 有工程时：要么起始提示摆着，要么对话区里已经有内容。
      // 不能只认 .msg-user —— 老工程回放的是最近 400 条事件，
      // 这些事件可能全是思考/工具，用户那句话根本不在里面。
      if (document.querySelectorAll('.starter').length >= 3) return true;
      const inner = document.querySelector('#conversation .conversation-inner');
      return !!inner && inner.children.length > 0;
    })()`,
  },
  {
    // 建模工坊：没有工程时点它应该弹一句提示，有工程时应该开窗 —— 两种都算对
    name: '建模工坊能打开',
    code: `(async () => {
      const btn = document.getElementById('openModelQuick');
      const modal = document.getElementById('modelModal');
      if (!btn || !modal) return false;
      btn.click();
      await new Promise(r => setTimeout(r, 400));
      const opened = modal.hidden === false
        && !!document.getElementById('modelName')
        && !!document.getElementById('modelPreview');
      const toasted = document.querySelectorAll('#toastStack .toast').length > 0;
      if (opened) {
        const closer = document.querySelector('#modelModal [data-close]');
        if (closer) closer.click();
        await new Promise(r => setTimeout(r, 200));
        return modal.hidden === true;
      }
      return toasted;
    })()`,
  },
  {
    // 贴图工坊：要能用「一次出几张候选 + 挑一张」这套流程
    name: '贴图工坊能出候选',
    code: `(async () => {
      const btn = document.getElementById('openTexturesQuick');
      const modal = document.getElementById('textureModal');
      if (!btn || !modal) return false;
      btn.click();
      await new Promise(r => setTimeout(r, 400));
      if (modal.hidden !== false) {
        return document.querySelectorAll('#toastStack .toast').length > 0; // 没工程时给提示也算对
      }
      const typed = document.getElementById('texPrompt');
      typed.value = '一颗红宝石';
      typed.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      const pattern = document.getElementById('texPattern');
      const palette = document.getElementById('texPalette');
      const zoom = document.getElementById('texZoom');
      const tiled = document.getElementById('texTiled');
      // 等它真的画出一批候选（画图是异步的，固定 sleep 在各机器上不稳）
      let cells = 0;
      for (let i = 0; i < 40 && cells === 0; i += 1) {
        await new Promise(r => setTimeout(r, 100));
        cells = document.querySelectorAll('#texVariants .variant').length;
      }
      const ok = {
        opts: pattern ? pattern.options.length : -1,
        palettes: palette ? palette.options.length : -1,
        zooms: zoom ? zoom.children.length : -1,
        tiled: !!tiled,
        kind: document.getElementById('texKind')?.value,
        cells,
      };
      const pass = ok.opts > 3 && ok.palettes > 10 && ok.zooms >= 4 && ok.tiled && ok.cells > 0;
      const closer = document.querySelector('#textureModal [data-close]');
      if (closer) closer.click();
      await new Promise(r => setTimeout(r, 150));
      return pass ? true : ok;
    })()`,
  },
  {
    // 建模工坊：形态下拉要真的有 20 种，贴图槽要跟着形态变
    name: '建模工坊的形态与贴图槽可用',
    code: `(async () => {
      const btn = document.getElementById('openModelQuick');
      const modal = document.getElementById('modelModal');
      if (!btn || !modal) return false;
      btn.click();
      await new Promise(r => setTimeout(r, 400));
      if (modal.hidden !== false) return true; // 没工程时是提示语，交给前面的检查
      const shape = document.getElementById('modelShape');
      const shapes = shape.options.length;
      const kind = document.getElementById('modelKind');
      kind.value = 'set';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      const slotInputs = document.querySelectorAll('#modelSlots input').length;
      // 换成一个要三张贴图的形态，槽位数量应该跟着变
      shape.value = 'cube_bottom_top';
      shape.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      const slots3 = document.querySelectorAll('#modelSlots input').length;
      const canvas = document.getElementById('modelPreview').querySelector('canvas');
      const closer = document.querySelector('#modelModal [data-close]');
      if (closer) closer.click();
      await new Promise(r => setTimeout(r, 200));
      const pass = shapes >= 18 && slotInputs >= 1 && slots3 === 3 && !!canvas;
      return pass ? true : { shapes, slotInputs, slots3, canvas: !!canvas };
    })()`,
  },
  {
    name: '主题变量已生效',
    code: `getComputedStyle(document.documentElement).getPropertyValue('--green').trim().length > 0`,
  },
  {
    name: '样式表已加载',
    code: `getComputedStyle(document.getElementById('shell')).display !== 'inline' && document.styleSheets.length >= 3`,
  },
];

async function evaluate(win, code) {
  try {
    return await win.webContents.executeJavaScript(code, true);
  } catch (err) {
    return { __error: String(err && err.message) };
  }
}

/**
 * @param {BrowserWindow} win
 * @returns {Promise<{ok:boolean, results:Array, consoleErrors:Array}>}
 */
async function run(win) {
  const consoleErrors = [];
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) consoleErrors.push(`${source}:${line} ${message}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    consoleErrors.push(`渲染进程崩溃：${JSON.stringify(details)}`);
  });

  // 等渲染层把首屏跑完（boot() 里有两轮 IPC + 回放整份对话记录）
  //
  // 判据必须是「首屏上真的有东西，而且是看得见的」：
  //   · 只看 boot 没了不行——它在打开工程之前就成立了；
  //   · 只用 querySelectorAll 数节点也不行——欢迎页的步骤一直在 DOM 里，
  //     哪怕它被 hidden 包着。老工程的长对话回放要好几秒，
  //     早一步开始查就会查到空对话框（历史上真这么误报过一次）。
  await new Promise((resolve) => {
    const started = Date.now();
    const tick = async () => {
      const ready = await evaluate(win, `(() => {
        const boot = document.getElementById('boot');
        if (!boot || boot.hidden !== true) return false;
        const shown = (node) => !!node && node.getClientRects().length > 0;
        const welcome = document.getElementById('welcome');
        if (shown(welcome)) return document.querySelectorAll('#welcome .welcome-step').length >= 3;
        if (!shown(document.getElementById('shell'))) return false;
        return document.querySelectorAll('#conversation .msg-user, #starters .starter').length > 0;
      })()`);
      if (ready === true || Date.now() - started > 30000) resolve();
      else setTimeout(tick, 200);
    };
    tick();
  });

  const results = [];
  for (const check of CHECKS) {
    const value = await evaluate(win, check.code);
    results.push({ name: check.name, ok: value === true, value: value === true ? '' : JSON.stringify(value) });
  }

  // 打开新建工程弹层，确认版本矩阵真的填进去了
  const modal = await evaluate(win, `(async () => {
    document.getElementById('newProject').click();
    await new Promise(r => setTimeout(r, 900));
    const grid = document.getElementById('versionGrid');
    const loaders = document.getElementById('loaderRow');
    const ok = grid && grid.children.length > 3 && loaders && loaders.children.length > 0;
    document.querySelector('#newModal [data-close]').click();
    return ok;
  })()`);
  results.push({ name: '新建弹层版本矩阵可渲染', ok: modal === true, value: modal === true ? '' : JSON.stringify(modal) });

  // 设置弹层能打开并渲染模型表单
  const settingsOk = await evaluate(win, `(async () => {
    document.getElementById('openSettings').click();
    await new Promise(r => setTimeout(r, 700));
    const body = document.getElementById('settingsBody');
    const ok = body && body.querySelectorAll('input').length > 2;
    document.querySelector('#settingsModal [data-close]').click();
    return ok;
  })()`);
  results.push({ name: '设置里的模型表单可渲染', ok: settingsOk === true, value: settingsOk === true ? '' : JSON.stringify(settingsOk) });

  const ok = results.every((r) => r.ok) && consoleErrors.length === 0;
  return { ok, results, consoleErrors };
}

function writeReport(dir, report) {
  try {
    const file = path.join(dir, 'ui-selftest.json');
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    return file;
  } catch {
    return '';
  }
}

module.exports = { run, writeReport };
