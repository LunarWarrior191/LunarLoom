'use strict';
/**
 * PNG 读写。
 *
 * 编码用纯 JS（zlib + 手写 IHDR/IDAT/IEND），任何环境都能出图；
 * 解码优先用 Electron 的 nativeImage（它能吃 JPEG/WebP），没有 Electron 时
 * 只支持我们自己编出来的 PNG —— 这个程序里需要「解码」的场合只有生图 API 回来的图。
 *
 * 缩放一律最近邻：像素画用双线性会糊成一团。
 */
const zlib = require('node:zlib');
const { crc32 } = require('./zip');

/* ------------------------------------------------------------------ 编码 */

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([len, body, crc]);
}

function encode({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // filter: none
    data.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type: RGBA
  ihdr[10] = 0;  // deflate
  ihdr[11] = 0;  // adaptive filter
  ihdr[12] = 0;  // no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ 解码 */

function decodeNative(buffer) {
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromBuffer(buffer);
  if (img.isEmpty()) throw new Error('这张图解不开（格式不支持？）');
  const size = img.getSize();
  const bitmap = img.toBitmap(); // BGRA
  const data = Buffer.alloc(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    data[i] = bitmap[i + 2];
    data[i + 1] = bitmap[i + 1];
    data[i + 2] = bitmap[i];
    data[i + 3] = bitmap[i + 3];
  }
  return { width: size.width, height: size.height, data };
}

/** 只认 8 位 RGBA、无交错的 PNG（我们自己编出来的那种）。 */
function decodePNG(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (offset < buffer.length) {
    const len = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6) throw new Error('只支持 8 位 RGBA 的 PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height * 4);
  const stride = width * 4;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const dest = y * stride;
    if (filter === 0) {
      row.copy(out, dest);
    } else if (filter === 1) {
      for (let i = 0; i < stride; i += 1) out[dest + i] = (row[i] + (i >= 4 ? out[dest + i - 4] : 0)) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) out[dest + i] = (row[i] + (y > 0 ? out[dest - stride + i] : 0)) & 0xff;
    } else {
      throw new Error('这个 PNG 用了还没实现的滤波器');
    }
  }
  return { width, height, data: out };
}

function decode(buffer) {
  try {
    return decodeNative(buffer);
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND' || /Cannot find module 'electron'/.test(err.message)) {
      return decodePNG(buffer);
    }
    // nativeImage 解不开 JPEG 之外的情况也走自己的解码器试一次
    try { return decodePNG(buffer); } catch { throw err; }
  }
}

/* ------------------------------------------------------------------ 变换 */

function resizeNearest(src, w, h) {
  const out = { width: w, height: h, data: Buffer.alloc(w * h * 4) };
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / h));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / w));
      const si = (sy * src.width + sx) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

function cropSquare(src) {
  const side = Math.min(src.width, src.height);
  const ox = Math.floor((src.width - side) / 2);
  const oy = Math.floor((src.height - side) / 2);
  const out = { width: side, height: side, data: Buffer.alloc(side * side * 4) };
  for (let y = 0; y < side; y += 1) {
    src.data.copy(out.data, y * side * 4, ((y + oy) * src.width + ox) * 4, ((y + oy) * src.width + ox + side) * 4);
  }
  return out;
}

/** 把接近纯白的像素抠成透明（很多生图模型不支持透明背景）。 */
function keyOutWhite(img, threshold = 246) {
  let touched = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] > 0 && img.data[i] >= threshold && img.data[i + 1] >= threshold && img.data[i + 2] >= threshold) {
      img.data[i + 3] = 0;
      touched += 1;
    }
  }
  return touched;
}

/** 量化到有限色板：像素画里颜色一多就脏。 */
function quantize(img, colors = 24) {
  const step = 255 / (colors - 1);
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] === 0) continue;
    for (let c = 0; c < 3; c += 1) {
      img.data[i + c] = Math.round(Math.round(img.data[i + c] / step) * step);
    }
  }
  return img;
}

/**
 * 多帧竖排成帧带。
 *
 * 注意：和其它变换不同，这里直接返回**编码好的 PNG buffer**（帧带写完就是文件内容，
 * 调用方不用再 encode 一次）。
 */
function frameStrip(frames) {
  const w = frames[0].width;
  const h = frames[0].height;
  const out = { width: w, height: h * frames.length, data: Buffer.alloc(w * h * frames.length * 4) };
  frames.forEach((frame, i) => frame.data.copy(out.data, i * w * h * 4));
  return encode(out);
}

module.exports = { decode, encode, resizeNearest, cropSquare, keyOutWhite, quantize, frameStrip };