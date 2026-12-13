'use strict';
/**
 * 极简 zip 写入器（只写不读）。
 *
 * 为什么不用第三方库：整包下载、基岩版 .mcaddon、源码导出都要打 zip，而这三处
 * 都是「写一次就完事」，自己写 100 行比引一个依赖更省事，也不受打包工具的影响。
 * 用 store（不压缩）和 deflate 两种方式，目录条目按需生成。
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function dosTime(date = new Date()) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() / 2) & 0x1f);
  const day = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0xf) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

/**
 * @param {Array<{name:string, data:Buffer|string, compress?:boolean}>} entries
 * @returns {Buffer}
 */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const { time, day } = dosTime();
  const seen = new Set();

  for (const raw of entries) {
    const name = String(raw.name).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const isDir = name.endsWith('/');
    const data = isDir ? Buffer.alloc(0) : Buffer.isBuffer(raw.data) ? raw.data : Buffer.from(String(raw.data ?? ''), 'utf8');
    const crc = crc32(data);
    const compress = raw.compress !== false && data.length > 64 && !isDir;
    const body = compress ? zlib.deflateRawSync(data) : data;
    const method = compress ? 8 : 0;
    const nameBuf = Buffer.from(name, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(day, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(isDir ? 0x10 : 0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(seen.size, 8);
  end.writeUInt16LE(seen.size, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

/** 把一个目录递归装进 entries（skip 用相对路径前缀过滤）。 */
function collectDir(rootDir, { prefix = '', skip = [], maxBytes = 200 * 1024 * 1024 } = {}) {
  const entries = [];
  let total = 0;
  const skipSet = skip.map((s) => s.replace(/\\/g, '/').replace(/\/+$/, ''));
  const walk = (dir, rel) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const relPath = rel ? `${rel}/${item.name}` : item.name;
      if (skipSet.some((s) => relPath === s || relPath.startsWith(`${s}/`))) continue;
      const abs = path.join(dir, item.name);
      if (item.isDirectory()) {
        entries.push({ name: `${prefix}${relPath}/` });
        walk(abs, relPath);
      } else if (item.isFile()) {
        let data;
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 32 * 1024 * 1024) continue; // 超大文件不进包
          total += stat.size;
          if (total > maxBytes) continue;
          data = fs.readFileSync(abs);
        } catch { continue; }
        entries.push({ name: `${prefix}${relPath}`, data });
      }
    }
  };
  walk(rootDir, '');
  return entries;
}

function writeZipFile(file, entries) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildZip(entries));
  return file;
}

module.exports = { buildZip, writeZipFile, collectDir, crc32 };