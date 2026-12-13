'use strict';
/**
 * 子进程收尾。
 *
 * Windows 上 child.kill() 只杀得掉直接起来的那个壳（cmd.exe），它拉起来的
 * gradle / java / ping 都还活着 —— 用户点了「停止」，编译其实还在后台跑。
 * 所以 Windows 走 taskkill /T 把整棵树一起收掉。
 */
const { spawn } = require('node:child_process');
const log = require('./logger');

/**
 * 杀掉一个子进程及其全部子孙。
 * @param {import('node:child_process').ChildProcess} child
 * @param {{ forceAfterMs?: number }} [opts]
 */
function killTree(child, { forceAfterMs = 0 } = {}) {
  if (!child || child.killed) return;
  if (process.platform === 'win32') {
    try {
      // /T 连子孙一起，/F 强制
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return;
    } catch (err) {
      log.warn('taskkill 失败，退回 child.kill：', err.message);
    }
  }
  try { child.kill('SIGTERM'); } catch { /* 已经没了 */ }
  if (forceAfterMs > 0) {
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已经没了 */ }
    }, forceAfterMs);
  }
}

module.exports = { killTree };
