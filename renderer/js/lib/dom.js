/**
 * DOM 小工具：所有 UI 模块共用。不引框架 —— 这个程序的界面元素数量有限，
 * 手写比带一个运行时更省事，也更容易和「事件流驱动」的渲染方式配合。
 */

export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export function frag() {
  return document.createDocumentFragment();
}

export function clear(node) {
  if (node) node.textContent = '';
  return node;
}

export function on(node, type, fn, opts) {
  node.addEventListener(type, fn, opts);
  return () => node.removeEventListener(type, fn, opts);
}

export function qs(sel, root = document) {
  return root.querySelector(sel);
}

export function qsa(sel, root = document) {
  return [...root.querySelectorAll(sel)];
}

/** 图标：用文字/符号顶上，避免为了几个小图标引一整套图标库。 */
const ICONS = {
  read: '📄', write: '✏️', edit: '🩹', ls: '📁', glob: '🔍', grep: '🔎', delete: '🗑',
  mc_texture: '🎨', mc_model: '🧊', mc_build: '📦', mc_check: '🧪', mc_api: '📚',
  read_image: '🖼',
  todo_write: '☑️', update_goal: '🎯', subagent: '🤝', bash: '⌨️',
  web_search: '🌐', web_fetch: '🌐',
};

export function icon(name) {
  return ICONS[name] || '•';
}

export function fmtSize(n) {
  if (!Number.isFinite(n)) return '';
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function fmtMs(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  return `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒`;
}

export function baseName(p) {
  return String(p || '').split('/').filter(Boolean).pop() || '';
}

/** 贴图/文件的绝对地址（走主进程注册的 mod-asset 协议）。 */
export function assetURL(projectId, relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return `mod-asset://p/${encodeURIComponent(projectId)}/${clean.split('/').map(encodeURIComponent).join('/')}`;
}

export function debounce(fn, ms = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function autoGrow(textarea, max = 200) {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, max)}px`;
}