'use strict';
/**
 * 生成应用图标（assets/icon.png + assets/icon.ico）。
 *
 *   node scripts/make-icon.js
 *
 * 不想为一个图标引 sharp 之类的依赖，所以用程序画：一块带像素纹理的绿色方块，
 * 和界面里的 logo 是同一个东西。ICO 直接用 PNG 载荷（Vista 之后都支持）。
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { crc32 } = require('../electron/core/zip');

function draw(size) {
  const data = Buffer.alloc(size * size * 4);
  const put = (x, y, r, g, b, a = 255) => {
    const i = (y * size + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
  };
  const pad = Math.round(size * 0.08);
  const radius = Math.round(size * 0.18);
  const inRounded = (x, y) => {
    const minX = pad; const maxX = size - pad - 1;
    if (x < minX || x > maxX) return false;
    const top = pad; const bottom = size - pad - 1;
    if (y < top || y > bottom) return false;
    const cx = Math.min(Math.max(x, minX + radius), maxX - radius);
    const cy = Math.min(Math.max(y, top + radius), bottom - radius);
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!inRounded(x, y)) { put(x, y, 0, 0, 0, 0); continue; }
      const t = (x + y) / (size * 2);
      let r = Math.round(47 + (35 - 47) * t);
      let g = Math.round(158 + (134 - 158) * t);
      let b = Math.round(68 + (58 - 68) * t);
      // 斜纹：和 logo-cube 里的 repeating-linear-gradient 一个意思
      const stripe = Math.floor((x + y) / Math.max(3, size / 16)) % 2 === 0;
      if (stripe) { r = Math.min(255, r + 26); g = Math.min(255, g + 30); b = Math.min(255, b + 22); }
      // 边缘压暗一圈，缩到 16px 也认得出
      const edge = Math.min(x - pad, y - pad, size - pad - 1 - x, size - pad - 1 - y);
      if (edge < Math.max(1, size / 32)) { r = Math.round(r * 0.72); g = Math.round(g * 0.72); b = Math.round(b * 0.72); }
      put(x, y, r, g, b);
    }
  }
  return { width: size, height: size, data };
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([len, body, crc]);
}

function toPNG(img) {
  const { width, height, data } = img;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 单张 PNG 塞进 ICO（Vista+ 支持 PNG 载荷）。 */
function toICO(pngBuffer, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0; entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngBuffer.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, pngBuffer]);
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });

const png256 = toPNG(draw(256));
fs.writeFileSync(path.join(outDir, 'icon.png'), png256);
fs.writeFileSync(path.join(outDir, 'icon.ico'), toICO(png256, 256));
console.log(`图标已生成：${path.join(outDir, 'icon.png')}（${png256.length} B）、icon.ico`);