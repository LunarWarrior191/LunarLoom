/** IPC 调用的一层薄封装：统一拆 {ok,data,error}，错误交给调用方决定怎么提示。 */
export async function call(fn, ...args) {
  const res = await fn(...args);
  if (!res) throw new Error('主进程没有响应');
  if (res.ok === false) throw new Error(res.error || '操作失败');
  return res.data;
}

export const api = window.api;

export function toast(message, kind = '') {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`.trim();
  node.textContent = message;
  stack.appendChild(node);
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 220);
  }, kind === 'err' ? 5200 : 3200);
}

/** 需要确认的操作走这里，比 window.confirm 干净。 */
export function confirmAction(message) {
  return window.confirm(message);
}