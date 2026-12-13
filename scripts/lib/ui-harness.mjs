import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

/**
 * 无头浏览器的公共部分：静态服务 + 浏览器进程。
 *
 * 为什么不用 file://：真实 Chromium 会以 CORS 为由拒绝执行 file:// 下的外部 ES module，
 * 这正是这个程序早期「卡在正在打开工作台」的根因。所以预览和点击走查都跑在 http 上，
 * 跟主进程的 app:// 协议同构。
 */

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function findBrowser() {
  for (const file of BROWSERS) if (fs.existsSync(file)) return file;
  return '';
}

/** 跑一次浏览器并等它退出（必须异步：服务就在这个进程里）。 */
export function runBrowser(browser, args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('浏览器超时'));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', () => { clearTimeout(timer); resolve({ stdout, stderr }); });
  });
}

/**
 * 起一个静态服务。
 * @param {object} opts
 * @param {string} opts.root          静态根目录
 * @param {Record<string,string>} [opts.pages] 额外路由：路径 → HTML
 */
export async function startStaticServer({ root, pages = {} }) {
  const server = http.createServer((req, res) => {
    let pathname = '/';
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch { /* ignore */ }
    if (Object.prototype.hasOwnProperty.call(pages, pathname)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(pages[pathname]);
      return;
    }
    const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
    const abs = path.join(root, rel);
    if (!abs.startsWith(root) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(fs.readFileSync(abs));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port, url: (p) => `http://127.0.0.1:${server.address().port}${p}` };
}

/** 从 --dump-dom 的输出里取一段 JSON（我们把它塞在一个 <pre id="report"> 里）。 */
export function readReport(domDump) {
  const m = domDump.match(/<pre id="report"[^>]*>([\s\S]*?)<\/pre>/);
  if (!m) return null;
  const text = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
