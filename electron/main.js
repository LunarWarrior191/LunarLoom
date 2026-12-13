'use strict';
/**
 * 主进程入口。
 *
 * 只做四件事：开窗、注册协议、挂 IPC、处理退出。
 * 业务逻辑全在各模块里（core / llm / kernel / tools / mc / projects）。
 */
const { app, BrowserWindow, protocol, net, shell, Menu, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { ensureDirs, dirs, resolveInside, migrateLegacyRoot } = require('./core/paths');
const log = require('./core/logger');
const config = require('./core/config');
const router = require('./ipc/router');

const isDev = process.argv.includes('--dev') || !app.isPackaged;

// 自定义协议：
//   app://  渲染层自己的文件。**必须走协议，不能 loadFile** ——
//           Chromium 会以 CORS 为由拒绝执行 file:// 下的外部 ES module，
//           `<script type="module" src="js/app.js">` 直接不运行，界面就永远停在启动屏。
//   mod-asset://  让渲染层能安全地加载工程里的图片/模型（只允许工程目录内）
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'mod-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } },
]);

/** 渲染层能加载的文件类型。少了 text/javascript 这一条，module 依然不执行。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

let mainWindow = null;

function createWindow() {
  const cfg = config.get();
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: cfg.ui?.theme === 'dark' ? '#14171a' : '#f6f7f3',
    title: 'LunarLoom',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload 需要 require('node:path')
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL('app://bundle/index.html');

  // 渲染层的报错也进主进程日志：用户截图只发一句话时，这条日志能定位问题
  mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) log.warn(`[renderer] ${source}:${line} ${message}`);
  });

  // 外链一律走系统浏览器，窗口里不开第二个 webview
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'F12' || (input.control && input.key.toLowerCase() === 'i')) {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }
  return mainWindow;
}

/** app://bundle/<相对路径> → renderer/ 里的文件（只允许 renderer 目录内） */
function registerAppProtocol() {
  const root = path.join(__dirname, '..', 'renderer');
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const abs = resolveInside(root, rel);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        return new Response('not found', { status: 404 });
      }
      const body = await fs.promises.readFile(abs);
      return new Response(body, {
        headers: {
          'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      log.warn('渲染层协议出错：', err.message);
      return new Response('error', { status: 500 });
    }
  });
}

/** mod-asset://p/<projectId>/<相对路径> → 工程目录里的文件 */
function registerAssetProtocol() {
  protocol.handle('mod-asset', async (request) => {
    try {
      const url = new URL(request.url);
      const [, kind, projectId, ...rest] = url.pathname.split('/');
      if (kind !== 'p' || !projectId) return new Response('bad request', { status: 400 });
      const rel = decodeURIComponent(rest.join('/'));
      const base = dirs.projectWorkspace(projectId);
      const abs = rel ? resolveInside(base, rel) : base;
      if (!fs.existsSync(abs)) return new Response('not found', { status: 404 });
      return net.fetch(pathToFileURL(abs).toString());
    } catch (err) {
      log.warn('资产协议出错：', err.message);
      return new Response('error', { status: 500 });
    }
  });
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开数据目录', click: () => shell.openPath(dirs.root()) },
        { label: '打开日志', click: () => shell.openPath(log.logFile()) },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // 改过名：老用户的数据在旧目录里（见 core/paths.js 的 LEGACY_DIR_NAME），先搬过来再建目录
    const moved = migrateLegacyRoot();
    ensureDirs();
    if (moved) log.info(`已把旧数据从 ${moved.from} 搬到 ${moved.to}`);
    log.info(`启动 LunarLoom ${app.getVersion()}（Electron ${process.versions.electron}）`);
    nativeTheme.themeSource = config.get().ui?.theme === 'dark' ? 'dark' : 'light';
    registerAppProtocol();
    registerAssetProtocol();
    router.register();
    buildMenu();
    const win = createWindow();

    // `--self-test`：开隐藏窗口把渲染层跑一遍，把结论写成 JSON 再退出。
    // 打包前用它确认「界面这一层」没有问题（主进程能起不代表渲染层能跑）。
    if (process.argv.includes('--self-test')) {
      win.hide();
      const selftest = require('./selftest');
      try {
        const report = await selftest.run(win);
        const file = selftest.writeReport(dirs.root(), report);
        log.info(`界面自测${report.ok ? '通过' : '失败'}：${file}`);
        app.exit(report.ok ? 0 : 1);
      } catch (err) {
        log.error('界面自测异常：', err);
        app.exit(2);
      }
      return;
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  process.on('uncaughtException', (err) => log.error('未捕获异常：', err));
  process.on('unhandledRejection', (err) => log.error('未处理的 Promise：', err));
}