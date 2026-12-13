'use strict';
/**
 * 看图工具 read_image。
 *
 * 桌面版的对话协议是纯文本的（不是所有自定义 API 都吃图片输入），所以这里不"贴图"，
 * 而是把图读成模型能用的信息：尺寸、是否动画帧带、主色板、透明度占比。
 * 用户发一张参考图说「照这个画」，模型拿到这几点就够了。
 */
const fs = require('node:fs');
const path = require('node:path');
const png = require('../core/png');
const { resolveInside } = require('../core/paths');

function toHex([r, g, b]) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** 粗略主色：把颜色量化到 32 级再计数。 */
function palette(img, max = 6) {
  const buckets = new Map();
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3];
    if (a < 32) continue;
    const key = `${img.data[i] >> 5},${img.data[i + 1] >> 5},${img.data[i + 2] >> 5}`;
    const cur = buckets.get(key) || { n: 0, sum: [0, 0, 0] };
    cur.n += 1;
    cur.sum[0] += img.data[i];
    cur.sum[1] += img.data[i + 1];
    cur.sum[2] += img.data[i + 2];
    buckets.set(key, cur);
  }
  const total = [...buckets.values()].reduce((s, b) => s + b.n, 0) || 1;
  return [...buckets.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, max)
    .map((b) => ({ hex: toHex(b.sum.map((v) => Math.round(v / b.n))), share: Math.round((b.n / total) * 100) }));
}

const readImage = {
  name: 'read_image',
  description: '看一张工程里的图片（用户上传的参考图、刚画好的贴图）：给出尺寸、主色板和透明区域占比。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '图片路径，相对工程根目录' },
    },
    required: ['path'],
  },
  async run(args, ctx) {
    // 允许看 uploads/ 下的参考图
    const base = ctx.workspace;
    let abs;
    try {
      abs = resolveInside(base, args.path);
    } catch {
      const uploads = path.join(base, '..', 'uploads');
      abs = path.join(uploads, path.basename(String(args.path)));
    }
    if (!fs.existsSync(abs)) return { ok: false, content: `找不到这张图：${args.path}` };

    let img;
    try {
      img = png.decode(fs.readFileSync(abs));
    } catch (err) {
      return { ok: false, content: `这张图解不开：${err.message}` };
    }

    const { width, height } = img;
    let transparent = 0;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 32) transparent += 1;
    const framing = height % width === 0 && height > width ? `竖向帧带，${height / width} 帧动画` : '单帧';
    const colors = palette(img);

    return {
      ok: true,
      content: [
        `${path.relative(base, abs).replace(/\\/g, '/')}：${width}×${height}，${framing}`,
        `透明像素占 ${Math.round((transparent / (width * height)) * 100)}%`,
        `主色：${colors.map((c) => `${c.hex}(${c.share}%)`).join(' ')}`,
        width === 16 || width === 32 ? '尺寸符合原版贴图规范。' : '尺寸不是 16/32，游戏里会缩放，细节会丢。',
      ].join('\n'),
      meta: { kind: 'texture', width, height, colors: colors.map((c) => c.hex) },
    };
  },
};

module.exports = { tool: readImage, palette };