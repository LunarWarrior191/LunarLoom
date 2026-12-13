'use strict';
/**
 * 贴图工具 mc_texture。
 *
 * 三条路：
 *   1. 生图 API（OpenAI Images 或自定义 HTTP）—— 拿到 1024 大图，居中裁方，
 *      最近邻缩到 16×16，抠白底，量化色板，落成游戏能用的 PNG；
 *   2. 本地程序化（procedural）—— 没配生图 API 也能出图：按提示词挑色板、
 *      按哈希撒噪点、按用途决定是满铺（方块）还是带透明底的图形（物品）。
 *   3. 动画：传 frames 就生成竖排帧带 + 同名 .mcmeta。
 *
 * 这个工具只负责「画出来 + 放到正确位置」，注册到游戏里是模型写代码的事。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveInside } = require('../core/paths');
const png = require('../core/png');
const pixel = require('../core/pixel');
const log = require('../core/logger');

/* ------------------------------------------------------------------ 色板 */

/**
 * 一套色板 = 暗部 / 主色 / 亮部三个点，中间的档由 ramp() 插出来。
 *
 * 「自动」按提示词命中关键词；命不中就用提示词的哈希挑一套 ——
 * 这样同一句话每次颜色都一样，不会「重画一次全变了」。
 * 界面上也可以直接点名，做系列方块时尤其有用（十几块得是同一个色系）。
 */
const PALETTES = [
  { id: 'fire', name: '火焰', keys: ['火', '焰', '岩浆', 'fire', 'flame', 'lava', 'burn'], base: '#e2551f', shade: '#8c2b0c', light: '#ffb703' },
  { id: 'water', name: '水', keys: ['水', '海', '河', 'water', 'ocean', 'wave'], base: '#2f6df6', shade: '#173f9c', light: '#7fd0ff' },
  { id: 'ice', name: '冰雪', keys: ['冰', '雪', 'ice', 'snow', 'frost'], base: '#9fd8f5', shade: '#4f8fc0', light: '#ffffff' },
  { id: 'grass', name: '草木', keys: ['草', '叶', '自然', 'grass', 'leaf', 'nature', 'plant'], base: '#4f9b3a', shade: '#2c6423', light: '#8fd45a' },
  { id: 'wood', name: '木头', keys: ['木', '树', 'wood', 'oak', 'plank', 'log'], base: '#a5702f', shade: '#6b4319', light: '#d0a05a' },
  { id: 'stone', name: '石头', keys: ['石', '岩', 'stone', 'rock', 'cobble'], base: '#8b8b8b', shade: '#5c5c5c', light: '#b6b6b6' },
  { id: 'gold', name: '黄金', keys: ['金', 'gold', 'golden'], base: '#f2c230', shade: '#a67c00', light: '#ffe98a' },
  { id: 'iron', name: '钢铁', keys: ['铁', '钢', 'iron', 'steel', 'metal'], base: '#c8ccd0', shade: '#7d848b', light: '#eef1f4' },
  { id: 'gem', name: '宝石', keys: ['钻', 'diamond', 'gem', 'crystal', '水晶', '红宝', 'ruby', '蓝宝', 'sapphire', 'emerald', '绿宝'], base: '#4fe0d0', shade: '#1c8e86', light: '#c5fff8' },
  { id: 'ruby', name: '红宝石', keys: ['红宝', 'ruby'], base: '#d94f6a', shade: '#7c1e33', light: '#ffb3c1' },
  { id: 'magic', name: '魔法', keys: ['魔法', '紫', 'magic', 'arcane', 'void', 'ender', '末影'], base: '#8b5cf6', shade: '#4c1d95', light: '#d8c4ff' },
  { id: 'blood', name: '血肉', keys: ['血', '肉', 'blood', 'flesh', 'demon', '恶魔'], base: '#a11c1c', shade: '#5c0d0d', light: '#e2555a' },
  { id: 'pumpkin', name: '南瓜橙', keys: ['南瓜', '橙', 'pumpkin', 'orange', 'lantern', '灯'], base: '#e8890c', shade: '#9a5200', light: '#ffd166' },
  { id: 'dark', name: '暗夜', keys: ['夜', '暗', '黑', 'dark', 'night', 'shadow', 'oblivion'], base: '#2b2b3a', shade: '#111119', light: '#5a5a7a' },
  { id: 'holy', name: '圣光', keys: ['光', '圣', 'light', 'holy', 'angel', '天堂'], base: '#fff3c4', shade: '#d8b45a', light: '#ffffff' },
  { id: 'poison', name: '毒液', keys: ['毒', '酸', 'poison', 'acid', 'slime', '粘液'], base: '#7ac943', shade: '#3f7a1f', light: '#c8f08a' },
  { id: 'pink', name: '粉花', keys: ['粉', '花', 'pink', 'flower', 'petal'], base: '#f06fa8', shade: '#a83c6c', light: '#ffc2dc' },
];

/** 按 id 或名字找一套色板。 */
function findPalette(idOrName) {
  const key = String(idOrName || '').toLowerCase();
  if (!key) return null;
  return PALETTES.find((p) => p.id === key || p.name === idOrName) || null;
}

function pickPalette(prompt) {
  const text = String(prompt || '').toLowerCase();
  let best = null;
  let bestScore = 0;
  for (const p of PALETTES) {
    const score = p.keys.reduce((n, k) => (text.includes(k.toLowerCase()) ? n + 1 : n), 0);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (best) return best;
  // 没命中关键词：按哈希从色板里挑一个，至少保证同一个提示词每次颜色一致
  const h = crypto.createHash('md5').update(text).digest()[0];
  return PALETTES[h % PALETTES.length];
}

/**
 * 把「界面上选的色板」或「模型给的三个颜色」统一成 {base,shade,light}。
 *
 * 接受三种写法：色板 id/名字（'ruby' / '红宝石'）、{base,shade,light}，
 * 都不合法就返回 undefined —— 让下面退回按提示词自动挑，而不是画成一片黑。
 */
function normalizePalette(input) {
  if (!input) return undefined;
  if (typeof input === 'string') {
    const found = findPalette(input);
    return found ? { base: found.base, shade: found.shade, light: found.light } : undefined;
  }
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : null);
  const base = hex(input.base);
  if (!base) return undefined;
  return { base, shade: hex(input.shade) || base, light: hex(input.light) || base };
}

/* ------------------------------------------------------------------ 程序化生成 */

/**
 * 本地生成一张贴图。
 *
 * 真正的画法在 core/pixel.js（图案库、无缝噪声、色阶、描边），
 * 这里只负责：按提示词挑色板 → 交给它画 → 返回 PNG 需要的 img 结构。
 *
 * @param {object} o
 * @param {string} o.prompt
 * @param {number} o.size      16 / 32 / 64
 * @param {'item'|'block'|'gui'} o.kind
 * @param {string} [o.pattern] block 图案 id；不给就按提示词挑
 * @param {string} [o.shape]   item 形状 id；不给就按提示词挑
 * @param {number} [o.colors]  色阶档数（3..9）
 * @param {number|string} [o.seed] 同种子同参数 → 同一张图
 * @param {object} [o.palette] 直接指定主色 {base,shade,light}，跳过提示词匹配
 */
function proceduralTexture({ prompt, size = 16, kind = 'item', pattern, shape, colors = 5, seed = 0, palette }) {
  const pal = palette || pickPalette(prompt);
  const out = pixel.drawTexture({
    kind,
    pattern,
    shape,
    size,
    colors,
    seed: `${prompt}|${size}|${kind}|${seed}`,
    base: pal.base,
    shade: pal.shade,
    light: pal.light,
    prompt,
  });
  return out.img;
}

/* ------------------------------------------------------------------ 生图 API */

/** 超时 + 可取消：用户在界面点「停止」时不要再干等三分钟。 */
function timedSignal(ctx, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!ctx?.signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([ctx.signal, timeout]) : timeout;
}

function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? '' : String(vars[k])));
}

function readPath(obj, dotted) {
  return String(dotted || '').split('.').reduce((acc, key) => {
    if (acc === undefined || acc === null) return undefined;
    return acc[/^\d+$/.test(key) ? Number(key) : key];
  }, obj);
}

async function callImageApi(cfg, { prompt, size }, ctx) {
  const image = cfg.image || {};
  if (image.kind === 'custom-http') {
    const vars = { prompt, size, model: image.model, n: 1, width: size, height: size };
    const url = fillTemplate(image.url, vars);
    if (!url) throw new Error('自定义生图接口没有填 URL');
    const headers = { 'content-type': 'application/json' };
    for (const [k, v] of Object.entries(image.headers || {})) headers[k] = fillTemplate(v, vars);
    if (image.apiKey) headers.authorization = `Bearer ${image.apiKey}`;
    const body = image.body ? fillTemplate(image.body, vars) : JSON.stringify({ prompt, size });
    const res = await fetch(url, { method: 'POST', headers, body, signal: timedSignal(ctx, 180000) });
    if (!res.ok) throw new Error(`生图接口 ${res.status}：${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const value = readPath(data, image.responsePath || 'data.0.b64_json');
    if (!value) throw new Error(`在返回值里找不到 ${image.responsePath}`);
    return fetchImageValue(String(value), ctx);
  }

  // OpenAI Images 兼容
  const base = String(image.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const body = {
    model: image.model || 'gpt-image-1',
    prompt,
    n: 1,
    size: image.size || '1024x1024',
  };
  if (/gpt-image/i.test(body.model)) {
    body.background = 'transparent';
    body.output_format = 'png';
  } else {
    body.response_format = 'b64_json';
  }
  if (image.style) body.style = image.style;
  const res = await fetch(`${base}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${image.apiKey}` },
    body: JSON.stringify(body),
    signal: timedSignal(ctx, 180000),
  });
  if (!res.ok) throw new Error(`生图接口 ${res.status}：${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const item = (data.data || [])[0] || {};
  if (item.b64_json) return fetchImageValue(item.b64_json, ctx);
  if (item.url) return fetchImageValue(item.url, ctx);
  throw new Error('生图接口没有返回图片');
}

async function fetchImageValue(value, ctx) {
  if (/^https?:\/\//.test(value)) {
    const res = await fetch(value, { signal: timedSignal(ctx, 120000) });
    if (!res.ok) throw new Error(`下载生成的图片失败 ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return Buffer.from(value.replace(/^data:image\/\w+;base64,/, ''), 'base64');
}

/** 把提示词补成「像素画」语境，模型才画得对。 */
function texturePrompt(prompt, kind) {
  const which = kind === 'block' ? 'block texture that tiles seamlessly' : 'item sprite';
  return `Minecraft style ${which}, 16x16 pixel art, flat colors, hard pixel edges, strong dark outline, transparent background, no shadow, no text, centered, subject: ${prompt}`;
}

/* ------------------------------------------------------------------ 工具定义 */

const texture = {
  name: 'mc_texture',
  description: '画一张 Minecraft 贴图并保存到工程里。给物品/方块/界面用。会按配置调用生图 API，没配就用本地像素算法。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '保存到哪，例如 src/main/resources/assets/mymod/textures/item/ruby.png' },
      prompt: { type: 'string', description: '要画什么（中文或英文都行），例如「一颗红宝石，边缘发光」' },
      kind: {
        type: 'string',
        enum: ['item', 'block', 'gui'],
        description: 'item=带透明底的物品图；block=满铺（可平铺）的方块图；gui=界面图/图标',
      },
      size: { type: 'integer', description: '边长，默认 16；方块可用 16，界面图可用 64/128' },
      frames: { type: 'integer', description: '动画帧数（>1 会生成竖排帧带和 .mcmeta）' },
      pingpong: { type: 'boolean', description: '动画是否来回播（回文），循环处不会跳' },
      pattern: {
        type: 'string',
        description: '方块图案：stone/cobble/brick/planks/log_side/log_top/leaves/ore/sand/dirt/metal/crystal/fabric/tiles/checker/glass/noise。不给就按提示词挑',
      },
      shape: {
        type: 'string',
        description: '物品形状：gem/ingot/dust/shard/bottle/food/tool/cube/blob。不给就按提示词挑',
      },
      colors: { type: 'integer', description: '色阶档数 3..9，默认 5；像素画的干净来自有限色数' },
      palette: {
        type: 'string',
        description: '色板 id：fire/water/ice/grass/wood/stone/gold/iron/gem/ruby/magic/blood/pumpkin/dark/holy/poison/pink；不给就按提示词挑',
      },
      base: { type: 'string', description: '主色 #rrggbb（要精确控制颜色时给这个，和 palette 二选一）' },
      shade: { type: 'string', description: '暗部色 #rrggbb，配合 base 用' },
      light: { type: 'string', description: '亮部色 #rrggbb，配合 base 用' },
      seed: { type: 'integer', description: '换个数字就换一张同风格的图（做纹理变体用）' },
    },
    required: ['path', 'prompt'],
  },
  async run(args, ctx) {
    const cfg = ctx.config;
    const kind = ['block', 'gui'].includes(args.kind) ? args.kind : 'item';
    const size = Math.max(8, Math.min(256, Number(args.size) || 16));
    const abs = resolveInside(ctx.workspace, args.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });

    const drawOpts = {
      prompt: args.prompt,
      size,
      kind,
      pattern: args.pattern || undefined,
      shape: args.shape || undefined,
      colors: Math.max(3, Math.min(9, Number(args.colors) || 5)),
      seed: args.seed === undefined ? 0 : args.seed,
      // 色板：界面上点名的色板 > 模型给的三色 > 按提示词自动挑
      palette: normalizePalette(args.palette) || normalizePalette({
        base: args.base, shade: args.shade, light: args.light,
      }),
    };
    // 这次到底画的是哪种图案/形状：不给就按提示词挑，返回给界面回填用
    const usedPattern = kind === 'block' ? pixel.pickPattern(args.prompt, 'block', String(drawOpts.seed)) : null;
    const usedShape = kind === 'block' ? null : pixel.pickShape(args.prompt, String(drawOpts.seed));
    const finalPattern = drawOpts.pattern || usedPattern;
    const finalShape = drawOpts.shape || usedShape;
    let extra = '';

    const useApi = cfg.image?.enabled && cfg.image?.kind !== 'procedural' && cfg.image?.apiKey;
    let imageBuffer = null;
    let source = 'procedural';
    let picked = '';

    if (useApi) {
      try {
        const raw = await callImageApi(cfg, { prompt: texturePrompt(args.prompt, kind), size }, ctx);
        let img = png.decode(raw);
        img = png.cropSquare(img);
        img = png.resizeNearest(img, size, size);
        if (kind !== 'block') png.keyOutWhite(img);
        png.quantize(img, 28);
        imageBuffer = png.encode(img);
        source = cfg.image.kind;
      } catch (err) {
        // 用户点了「停止」就别再补一张本地图了 —— 那不是他要的结果
        if (err.name === 'AbortError' || ctx.signal?.aborted) {
          return { ok: false, content: '（已取消）画贴图被用户停掉了。' };
        }
        log.warn('生图 API 失败，退回本地生成：', err.message);
        ctx.emit?.({ type: 'notice', text: `生图接口没成功（${err.message.slice(0, 80)}），已用本地像素算法补一张。` });
      }
    }

    if (!imageBuffer) {
      const frames = Math.max(1, Math.min(8, Number(args.frames) || 1));
      const list = [];
      for (let i = 0; i < frames; i += 1) {
        // 动画帧：同一个图案，只挪种子，看起来像在动而不是在乱闪。
        // 单帧时不加后缀 —— 否则界面挑中的那张候选和落盘的这张会差一个种子，
        // 「候选就是成品」这句话就不成立了。
        list.push(proceduralTexture({ ...drawOpts, seed: frames > 1 ? `${drawOpts.seed}#${i}` : drawOpts.seed }));
      }
      imageBuffer = frames > 1 ? png.frameStrip(list) : png.encode(list[0]);
      if (frames > 1) {
        const meta = {
          animation: {
            frametime: 2,
            // 回文播放：正着放一遍再倒着放，循环处不会跳
            frames: args.pingpong
              ? [...Array.from({ length: frames }, (_, i) => i), ...Array.from({ length: frames - 2 }, (_, i) => frames - 2 - i)]
              : Array.from({ length: frames }, (_, i) => i),
            interpolate: false,
          },
        };
        fs.writeFileSync(`${abs}.mcmeta`, JSON.stringify(meta, null, 2));
        extra = ` · 动画 ${frames} 帧${args.pingpong ? '（回文）' : ''}`;
      }
    }

    fs.writeFileSync(abs, imageBuffer);
    const relPath = path.relative(ctx.workspace, abs).replace(/\\/g, '/');
    return {
      ok: true,
      content: `画好了：${relPath}（${size}×${size}，来源：${source}，${kind === 'block' ? '图案' : '形状'}：${finalPattern || finalShape}${extra}）`,
      meta: {
        kind: 'texture', path: relPath, width: size, height: size, source,
        bytes: imageBuffer.length,
        pattern: finalPattern,
        shape: finalShape,
        colors: drawOpts.colors,
        seed: drawOpts.seed,
        palette: drawOpts.palette || null,
      },
    };
  },
};

module.exports = {
  tool: texture,
  proceduralTexture,
  pickPalette,
  findPalette,
  normalizePalette,
  texturePrompt,
  PATTERNS: pixel.PATTERNS,
  SHAPES: pixel.SHAPE_LIST,
  PALETTES,
};
