'use strict';
/**
 * 脚手架总入口：按 loader 选模板，把文件落到 workspace。
 *
 * 只在工程第一次创建时跑（project.json 里记了 scaffolded: true 就不再覆盖），
 * 避免 AI 改过的文件被重新生成冲掉。
 */
const fs = require('node:fs');
const path = require('node:path');
const log = require('../core/logger');
const { resolveInside } = require('../core/paths');
const { sanitizeModId } = require('./templates/common');

const TEMPLATES = {
  fabric: require('./templates/fabric'),
  forge: require('./templates/forge'),
  neoforge: require('./templates/neoforge'),
  bedrock: require('./templates/bedrock'),
};

/** 16×16 的纯色 pack 图标（PNG 手写字节，不依赖任何图像库）。 */
function packIconPng(size = 64) {
  const zlib = require('node:zlib');
  const w = size;
  const h = size;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const checker = ((x >> 3) + (y >> 3)) % 2 === 0;
      const i = row + 1 + x * 3;
      raw[i] = checker ? 0x3f : 0x2a;
      raw[i + 1] = checker ? 0xa5 : 0x8a;
      raw[i + 2] = checker ? 0x4a : 0x38;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i += 1) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return crc ^ -1;
}

/**
 * @param {object} opts
 * @param {string} opts.dir          工程 workspace 目录
 * @param {object} opts.target       targets.js 里的一条
 * @param {string} opts.modid
 * @param {string} opts.name
 * @param {string} [opts.packageName]
 * @param {string} [opts.description]
 * @param {string[]} [opts.authors]
 */
async function scaffold(opts) {
  const template = TEMPLATES[opts.target.loader];
  if (!template) throw new Error(`还不支持 ${opts.target.loader} 的工程脚手架`);
  const plan = await template.plan({
    ...opts,
    modid: sanitizeModId(opts.modid),
  });
  const written = [];
  for (const file of plan.files) {
    const abs = resolveInside(opts.dir, file.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (file.binary === 'pack-icon') fs.writeFileSync(abs, packIconPng(64));
    else fs.writeFileSync(abs, file.content ?? '', 'utf8');
    written.push(file.path);
  }
  log.info(`脚手架完成 ${opts.target.id} → ${written.length} 个文件`);
  return { files: written, meta: plan.meta };
}

/** 把工程里的关键元信息读回来（AI 改了 modid 之后要用）。 */
function readMeta(dir) {
  const out = { modid: '', loader: '', mc: '' };
  try {
    const fabricMod = path.join(dir, 'src/main/resources/fabric.mod.json');
    if (fs.existsSync(fabricMod)) {
      const j = JSON.parse(fs.readFileSync(fabricMod, 'utf8'));
      out.modid = j.id;
      out.loader = 'fabric';
    }
    const neoMod = path.join(dir, 'src/main/resources/META-INF/neoforge.mods.toml');
    if (fs.existsSync(neoMod)) {
      const t = fs.readFileSync(neoMod, 'utf8');
      out.modid = (t.match(/modId\s*=\s*"([^"]+)"/) || [])[1] || out.modid;
      out.loader = 'neoforge';
    }
    const forgeMod = path.join(dir, 'src/main/resources/META-INF/mods.toml');
    if (fs.existsSync(forgeMod)) {
      const t = fs.readFileSync(forgeMod, 'utf8');
      out.modid = (t.match(/modId\s*=\s*"([^"]+)"/) || [])[1] || out.modid;
      out.loader = out.loader || 'forge';
    }
    const props = path.join(dir, 'gradle.properties');
    if (fs.existsSync(props)) {
      const t = fs.readFileSync(props, 'utf8');
      out.mc = (t.match(/^minecraft_version=(.+)$/m) || [])[1]?.trim() || out.mc;
    }
  } catch (err) {
    log.warn('读取工程元信息失败：', err.message);
  }
  return out;
}

module.exports = { scaffold, readMeta, packIconPng, TEMPLATES };