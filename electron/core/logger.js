'use strict';
/**
 * 日志：滚动写入 <userData>/logs/app.log，同时转发到 devtools 控制台。
 * 只做纯文本，不做结构化 —— 排查问题时直接看尾几行就够了。
 */
const fs = require('node:fs');
const path = require('node:path');
const { dirs } = require('./paths');

const MAX_BYTES = 2 * 1024 * 1024;
let stream = null;

function open() {
  if (stream) return stream;
  try {
    fs.mkdirSync(dirs.logs(), { recursive: true });
    const file = path.join(dirs.logs(), 'app.log');
    try {
      const stat = fs.statSync(file);
      if (stat.size > MAX_BYTES) fs.renameSync(file, path.join(dirs.logs(), 'app.old.log'));
    } catch { /* 第一次写 */ }
    stream = fs.createWriteStream(file, { flags: 'a' });
    // 日志写不进去不该让整个程序崩掉（用户删掉数据目录、磁盘满、文件被占用都会这样）。
    // 出错就退回「只往控制台打」。
    stream.on('error', () => {
      try { stream.end(); } catch { /* 已经坏了 */ }
      stream = { write() {} };
    });
  } catch {
    stream = { write() {} };
  }
  return stream;
}

function stamp() {
  const d = new Date();
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function fmt(args) {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return `${a.message}\n${a.stack || ''}`;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(' ');
}

function write(level, args) {
  const line = `[${stamp()}] ${level} ${fmt(args)}\n`;
  open().write(line);
  if (!process.env.LUNAR_QUIET) {
    (level === 'ERROR' ? console.error : console.log)(line.trimEnd());
  }
}

module.exports = {
  debug: (...a) => write('DEBUG', a),
  info: (...a) => write('INFO ', a),
  warn: (...a) => write('WARN ', a),
  error: (...a) => write('ERROR', a),
  logFile: () => path.join(dirs.logs(), 'app.log'),
};