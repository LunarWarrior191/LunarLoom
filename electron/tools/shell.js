'use strict';
/**
 * 命令执行工具 bash。
 *
 * 桌面版给了它，但有闸门：默认只允许在工程目录里跑，命令黑名单挡掉明显危险的东西，
 * 每次执行都进日志。这是「模型自己跑一下 javac / 看输出」的逃生舱，不是主力路径
 * （编译走 mc_build，因为那条路会处理 JDK、日志、产物收集）。
 */
const { spawn } = require('node:child_process');
const log = require('../core/logger');
const { killTree } = require('../core/proc');

const BLOCK = [
  /rm\s+-rf\s+[\\/]?(\s|$)/i,
  /format\s+[a-z]:/i,
  /del\s+\/[sfq].*[\\/]\*/i,
  /reg\s+(add|delete)/i,
  /shutdown/i,
  /curl.*\|\s*(ba)?sh/i,
  /Invoke-Expression/i,
];

const shell = {
  name: 'bash',
  description: '在工程目录里执行一条命令（Windows 用 PowerShell 语法的 cmd）。用来跑小工具、看文件、试命令。危险命令会被拒绝。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的命令' },
      timeout: { type: 'integer', description: '超时秒数，默认 120' },
    },
    required: ['command'],
  },
  async run(args, ctx) {
    const command = String(args.command || '').trim();
    if (!command) return { ok: false, content: '命令为空' };
    if (BLOCK.some((re) => re.test(command))) {
      return { ok: false, content: '这条命令被安全策略挡住了。如果确实需要，请让用户手动执行。' };
    }
    log.info(`[bash] ${command}`);
    const timeout = Math.min(Math.max(Number(args.timeout) || 120, 5), 900) * 1000;
    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'powershell' : '/bin/bash', isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['-lc', command], {
      cwd: ctx.workspace,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });

    let output = '';
    const onData = (chunk) => {
      if (output.length < 200000) output += chunk.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        killTree(child, { forceAfterMs: 2000 });
        resolve({ code: -1, timeout: true });
      }, timeout);
      ctx.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        killTree(child, { forceAfterMs: 2000 });
        resolve({ code: -1, aborted: true });
      }, { once: true });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code });
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, error: err.message });
      });
    });

    const trimmed = output.length > 12000 ? `${output.slice(0, 12000)}\n…（输出被截断）` : output;
    const reason = result.timeout ? '（超时）' : result.aborted ? '（已取消）' : '';
    // 进程都起不来（权限、找不到解释器）时必须把原因带回去，否则只剩一个退出码 -1
    const failure = result.error ? `\n启动失败：${result.error}` : '';
    return {
      ok: result.code === 0,
      content: `退出码 ${result.code}${reason}${failure}\n${trimmed || '（没有输出）'}`,
      meta: { kind: 'shell', code: result.code, error: result.error || '' },
    };
  },
};

module.exports = { tools: [shell], tool: shell };