'use strict';
/**
 * 像素贴图引擎。
 *
 * 这里只做「怎么把一个方块/物品画成 Minecraft 能用的 16×16」这件事，
 * 不碰文件、不碰网络 —— texture.js 负责选图、落盘、动画帧带。
 *
 * 三条硬规矩（都是踩过坑才写死的）：
 *   1. 所有噪声都按**环形格点**取值 —— 方块贴图必须四边接得上，
 *      普通 fbm 在边界上永远差一截，贴到游戏里就是一格一格的接缝。
 *   2. 颜色一律从「暗 → 主色 → 亮」的色阶里取，不直接算 float 颜色 ——
 *      像素画的干净来自有限色数，逐像素插值只会糊成一片。
 *   3. 同一个种子 + 同一组参数，出来的图必须一字节不差（测试靠这个）。
 */
const crypto = require('node:crypto');

/* ------------------------------------------------------------------ 随机 */

function makeRng(seed) {
  let s = crypto.createHash('md5').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/** 整数坐标哈希 → [0,1)。环形噪声的基本砖块。 */
function hash2(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

/**
 * 种子统一成 32 位整数。
 *
 * 噪声核心里到处是 `seed | 0`，字符串种子（界面用的是 "3#2" 这种）
 * 会被悄悄变成 0 —— 于是「换一批」出来的每一张都长得一样。这件事真发生过。
 */
function seedInt(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  return crypto.createHash('md5').update(String(seed)).digest().readUInt32LE(0);
}

/**
 * 可平铺的值噪声。
 * cells 必须是 size 的约数，x/y 到格点时对 cells 取模 —— 于是左右上下天然接上。
 */
function valueNoise(size, cells, seed) {
  const out = new Float32Array(size * size);
  const seedN = seedInt(seed);
  const c = Math.max(1, Math.round(cells));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const gx = (x / size) * c;
      const gy = (y / size) * c;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const tx = smooth(gx - x0);
      const ty = smooth(gy - y0);
      const wrap = (n) => ((n % c) + c) % c;
      const a = hash2(wrap(x0), wrap(y0), seedN);
      const b = hash2(wrap(x0 + 1), wrap(y0), seedN);
      const d = hash2(wrap(x0), wrap(y0 + 1), seedN);
      const e = hash2(wrap(x0 + 1), wrap(y0 + 1), seedN);
      const top = a + (b - a) * tx;
      const bottom = d + (e - d) * tx;
      out[y * size + x] = top + (bottom - top) * ty;
    }
  }
  return out;
}

/** 多个倍频叠加，振幅递减。cells 逐层乘 2，到超过 size 就停。 */
function fbm(size, seed, { octaves = 3, baseCells = 2 } = {}) {
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  let cells = baseCells;
  for (let o = 0; o < octaves && cells <= size; o += 1) {
    const layer = valueNoise(size, cells, seed + o * 977);
    for (let i = 0; i < out.length; i += 1) out[i] += layer[i] * amp;
    total += amp;
    amp *= 0.5;
    cells *= 2;
  }
  for (let i = 0; i < out.length; i += 1) out[i] /= total || 1;
  return out;
}

/* ------------------------------------------------------------------ 色阶 */

function hexToRgb(hex) {
  const v = String(hex).replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function rgbToHex(rgb) {
  return `#${rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 由「暗 / 主色 / 亮」三个点插值出一条色阶。
 * @returns {number[][]} steps 个 [r,g,b]，从暗到亮
 */
function ramp(shade, base, light, steps = 4) {
  const stops = [hexToRgb(shade), hexToRgb(base), hexToRgb(light)];
  const out = [];
  for (let i = 0; i < steps; i += 1) {
    const t = steps === 1 ? 1 : (i / (steps - 1)) * 2; // 0..2 跨两个区间
    const seg = Math.min(1, Math.floor(t));
    const k = t - seg;
    const a = stops[seg];
    const b = stops[seg + 1] || stops[seg];
    out.push([0, 1, 2].map((c) => Math.round(a[c] + (b[c] - a[c]) * k)));
  }
  return out;
}

/** 从一堆颜色里提取主色板（按出现次数，合并相近色）。 */
function extractPalette(img, max = 12) {
  const buckets = new Map();
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] < 8) continue;
    const key = `${img.data[i] >> 3},${img.data[i + 1] >> 3},${img.data[i + 2] >> 3}`;
    const hit = buckets.get(key);
    if (hit) {
      hit.n += 1;
      hit.r += img.data[i]; hit.g += img.data[i + 1]; hit.b += img.data[i + 2];
    } else {
      buckets.set(key, { n: 1, r: img.data[i], g: img.data[i + 1], b: img.data[i + 2] });
    }
  }
  const list = [...buckets.values()]
    .map((b) => ({ n: b.n, rgb: [b.r / b.n, b.g / b.n, b.b / b.n].map(Math.round) }))
    .sort((a, b) => b.n - a.n);
  const picked = [];
  for (const item of list) {
    if (picked.length >= max) break;
    const near = picked.some((p) => Math.abs(p.rgb[0] - item.rgb[0]) + Math.abs(p.rgb[1] - item.rgb[1]) + Math.abs(p.rgb[2] - item.rgb[2]) < 30);
    if (!near) picked.push(item);
  }
  return picked.map((p) => rgbToHex(p.rgb));
}

/** 把颜色贴到给定色板上（找最接近的一档）。 */
function snapToPalette(rgb, palette) {
  let best = palette[0];
  let bestD = Infinity;
  for (const c of palette) {
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (d < bestD) { best = c; bestD = d; }
  }
  return best;
}

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** 4×4 有序抖动后再贴色板 —— 大色阶过渡时不会出现死板的色带。 */
function ditherToPalette(img, palette) {
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const i = (y * img.width + x) * 4;
      if (img.data[i + 3] < 8) continue;
      const bias = (BAYER4[y % 4][x % 4] / 16 - 0.5) * 12;
      img.data[i] = Math.max(0, Math.min(255, img.data[i] + bias));
      img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + bias));
      img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + bias));
      const c = snapToPalette([img.data[i], img.data[i + 1], img.data[i + 2]], palette);
      img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2];
    }
  }
  return img;
}

/* ------------------------------------------------------------------ 深度 */

/** 邻域浮雕：把高度场当成石头的表面，边缘就有了「棱」。 */
function emboss(h, size, amount = 1) {
  const out = new Float32Array(h.length);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x;
      const left = h[y * size + ((x - 1 + size) % size)];
      const up = h[((y - 1 + size) % size) * size + x];
      out[i] = h[i] + ((h[i] - left) + (h[i] - up)) * 0.5 * amount;
    }
  }
  return out;
}

/** 抖动格点（Worley）：每个格子一个随机点，取最近距离 —— 碎石/晶体的基础。 */
function worley(size, cells, seed) {
  const c = Math.max(1, Math.round(cells));
  const sites = [];
  const rand = makeRng(seed);
  for (let y = 0; y < c; y += 1) {
    for (let x = 0; x < c; x += 1) sites.push([x + 0.2 + rand() * 0.6, y + 0.2 + rand() * 0.6]);
  }
  const dist = new Float32Array(size * size);
  const second = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = ((x + 0.5) / size) * c;
      const py = ((y + 0.5) / size) * c;
      let d1 = Infinity;
      let d2 = Infinity;
      for (const [sx, sy] of sites) {
        // 环形取最近的那一份格子，边缘才接得上
        for (let ox = -1; ox <= 1; ox += 1) {
          for (let oy = -1; oy <= 1; oy += 1) {
            const dx = px - (sx + ox * c);
            const dy = py - (sy + oy * c);
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
          }
        }
      }
      dist[y * size + x] = d1;
      second[y * size + x] = d2;
    }
  }
  return { dist, edge: second.map((s, i) => s - dist[i]) };
}

/* ------------------------------------------------------------------ 图案 */

function normalize(arr) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of arr) { if (v < min) min = v; if (v > max) max = v; }
  const span = max - min || 1;
  return Float32Array.from(arr, (v) => (v - min) / span);
}

/**
 * 每种图案给一张 [0,1] 的高度场。
 * 高度场只表达「这里凸/凹/深浅」，上色统一交给色阶，所以图案可以随便加。
 */
const HEIGHT = {
  /** 纯噪声：最像原版石头 */
  noise: (size, seed) => fbm(size, seed, { octaves: 3, baseCells: 2 }),

  /** 石头：粗噪声 + 细粒 */
  stone: (size, seed) => {
    const coarse = fbm(size, seed, { octaves: 2, baseCells: 1 });
    const fine = fbm(size, seed + 31, { octaves: 2, baseCells: 4 });
    return normalize(Float32Array.from(coarse, (v, i) => v * 0.7 + fine[i] * 0.3));
  },

  /** 圆石：碎石块 + 深色缝 */
  cobble: (size, seed) => {
    const { dist, edge } = worley(size, Math.max(2, size / 5), seed);
    const seam = normalize(edge);
    const grain = fbm(size, seed + 7, { octaves: 2, baseCells: 4 });
    return normalize(Float32Array.from(dist, (d, i) => (d * 0.55 + grain[i] * 0.45) * (seam[i] < 0.18 ? 0.35 : 1)));
  },

  /** 砖：错缝排列，缝是暗的 */
  brick: (size, seed) => {
    const rowH = Math.max(2, Math.round(size / 4));
    const brickW = Math.max(3, Math.round(size / 2));
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      const row = Math.floor(y / rowH);
      const offset = (row % 2) * Math.round(brickW / 2);
      for (let x = 0; x < size; x += 1) {
        const inRow = y % rowH;
        const bx = (x + offset) % brickW;
        // 缝放在行/块的低边：这样最后一列接回第一列时正好是「砖-缝-砖」，平铺不断
        const mortar = inRow === 0 || bx === 0;
        const tone = 0.55 + hash2(Math.floor((x + offset) / brickW), row, seed) * 0.45;
        out[y * size + x] = mortar ? 0.12 : tone;
      }
    }
    return out;
  },

  /** 木板：横向长条 + 木纹 */
  planks: (size, seed) => {
    const boardH = Math.max(2, Math.round(size / 4));
    const grain = fbm(size, seed, { octaves: 2, baseCells: 2 });
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      const board = Math.floor(y / boardH);
      const seam = y % boardH === 0;
      const tone = 0.6 + hash2(0, board, seed) * 0.4;
      for (let x = 0; x < size; x += 1) {
        out[y * size + x] = seam ? 0.1 : tone * (0.8 + grain[y * size + x] * 0.4);
      }
    }
    return out;
  },

  /** 原木侧面：竖向纹理 */
  log_side: (size, seed) => {
    const grain = fbm(size, seed, { octaves: 3, baseCells: 2 });
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const stripes = 0.5 + 0.5 * Math.sin((x / size) * Math.PI * 6 + grain[y * size + x] * 3);
        out[y * size + x] = stripes * 0.6 + grain[y * size + x] * 0.4;
      }
    }
    return normalize(out);
  },

  /** 原木截面：年轮 + 树皮边 */
  log_top: (size, seed) => {
    const grain = fbm(size, seed + 3, { octaves: 2, baseCells: 2 });
    const out = new Float32Array(size * size);
    const cx = (size - 1) / 2;
    const cy = (size - 1) / 2;
    const maxR = size / 2;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const r = Math.hypot(x - cx, y - cy) / maxR;
        const rings = 0.5 + 0.5 * Math.sin(r * Math.PI * 5 + grain[y * size + x] * 2);
        const bark = r > 0.86 ? 0.15 : 1;
        out[y * size + x] = rings * bark;
      }
    }
    return normalize(out);
  },

  /** 树叶：噪点 + 透明孔 */
  leaves: (size, seed) => {
    const grain = fbm(size, seed, { octaves: 3, baseCells: 2 });
    const h = normalize(grain);
    const rand = makeRng(`holes|${seed}`);
    const alpha = new Uint8Array(size * size).fill(255);
    for (let i = 0; i < h.length; i += 1) {
      // 约 18% 的孔，但保证不连通成大片 —— 像素画里洞太大就读不懂了
      if (h[i] < 0.3 && rand() < 0.6) alpha[i] = 0;
    }
    return { h, alpha };
  },

  /** 矿石：石头底 + 一块矿脉 */
  ore: (size, seed) => {
    const base = HEIGHT.stone(size, seed);
    const rand = makeRng(`ore|${seed}`);
    const blob = new Float32Array(size * size);
    const cx = Math.round(size * (0.28 + rand() * 0.44));
    const cy = Math.round(size * (0.28 + rand() * 0.44));
    const r = size * (0.22 + rand() * 0.12);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot(x - cx, y - cy);
        // 边缘做点锯齿，别是个正圆
        const wobble = 1 + (hash2(x, y, seed + 11) - 0.5) * 0.5;
        if (d < r * wobble) blob[y * size + x] = 1;
      }
    }
    const out = Float32Array.from(base, (v, i) => (blob[i] ? 0.95 : v * 0.8));
    return { h: normalize(out), vein: blob };
  },

  /** 沙子/泥土共用的细颗粒 */
  sand: (size, seed) => {
    const fine = fbm(size, seed, { octaves: 4, baseCells: 2 });
    const rand = makeRng(`dots|${seed}`);
    const out = Float32Array.from(fine, (v) => v);
    for (let i = 0; i < out.length; i += 1) if (rand() > 0.9) out[i] = Math.min(1, out[i] + 0.12);
    return normalize(out);
  },

  dirt: (size, seed) => {
    const base = fbm(size, seed, { octaves: 3, baseCells: 2 });
    const rand = makeRng(`pebble|${seed}`);
    for (let i = 0; i < base.length; i += 1) if (rand() > 0.93) base[i] = Math.min(1, base[i] + 0.3);
    return normalize(base);
  },

  /** 金属：斜向拉丝 + 一条高光 */
  metal: (size, seed) => {
    const grain = fbm(size, seed, { octaves: 2, baseCells: 4 });
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const brush = 0.5 + 0.5 * Math.sin(((x + y) / size) * Math.PI * 8 + grain[y * size + x] * 2);
        const shine = x + y < size * 0.7 ? 0.15 : 0;
        out[y * size + x] = brush * 0.85 + shine;
      }
    }
    return normalize(out);
  },

  /** 水晶：平切面（每块石头一个面，面内一个色） */
  crystal: (size, seed) => {
    const { dist, edge } = worley(size, Math.max(2, size / 4), seed);
    const facet = Float32Array.from(dist, (d, i) => (edge[i] < 0.25 ? 0.1 : 0.45 + ((i * 37) % 7) / 12));
    return normalize(facet);
  },

  /** 布：经纬 + 细噪点 */
  fabric: (size, seed) => {
    const grain = fbm(size, seed, { octaves: 2, baseCells: 4 });
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const weave = (x % 2 === 0) !== (y % 2 === 0) ? 0.72 : 0.5;
        out[y * size + x] = weave * 0.8 + grain[y * size + x] * 0.2;
      }
    }
    return normalize(out);
  },

  /** 地砖：正方形砖 + 缝 */
  tiles: (size, seed) => {
    const cell = Math.max(2, Math.round(size / 4));
    const rand = makeRng(`tile|${seed}`);
    const tones = Array.from({ length: 16 }, () => 0.55 + rand() * 0.45);
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const seam = x % cell === 0 || y % cell === 0;
        const idx = (Math.floor(y / cell) * 4 + Math.floor(x / cell)) % tones.length;
        out[y * size + x] = seam ? 0.1 : tones[idx];
      }
    }
    return out;
  },

  /** 棋盘：两种颜色 */
  checker: (size, seed) => {
    const cell = Math.max(2, Math.round(size / 4));
    const out = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        out[y * size + x] = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? 0.95 : 0.35;
      }
    }
    return out;
  },

  /** 玻璃：中间近乎透明，只留边框 */
  glass: (size, seed) => {
    const grain = fbm(size, seed, { octaves: 2, baseCells: 2 });
    const out = new Float32Array(size * size);
    const alpha = new Uint8Array(size * size).fill(0);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const onEdge = x === 0 || y === 0 || x === size - 1 || y === size - 1;
        out[y * size + x] = onEdge ? 0.85 : grain[y * size + x] * 0.5;
        if (onEdge) alpha[y * size + x] = 255;
      }
    }
    return { h: out, alpha };
  },
};

/* ------------------------------------------------------------------ 物品形状 */

/** 物品用的形状遮罩：1 = 画，0 = 透明。 */
const SHAPES = {
  /** 宝石：六边形，切面明显 */
  gem: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    const cx = (size - 1) / 2;
    const cy = (size - 1) / 2;
    const r = size * 0.42;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = Math.abs(x - cx) / r;
        const dy = Math.abs(y - cy) / r;
        // 宝石轮廓：上半收窄，下半拉长；0.94 是为了留一圈透明边，
        // 贴边画的东西放进物品栏里会被裁掉一角
        const inShape = dx * 0.9 + (y < cy ? dy * 1.45 : dy * 0.85) <= 0.94;
        if (inShape) {
          mask[y * size + x] = 1;
          height[y * size + x] = (x - cx) + (y - cy) < 0 ? 1 : 0.45;
        }
      }
    }
    return { mask, height };
  },

  /** 锭：斜放的梯形 */
  ingot: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const u = x / (size - 1);
        const v = y / (size - 1);
        const top = 0.28 + (u - 0.5) * 0.12;
        const bottom = 0.78 - (u - 0.5) * 0.12;
        if (v > 0.22 && v < 0.8 && u > 0.14 && u < 0.86) {
          mask[y * size + x] = 1;
          height[y * size + x] = v < top ? 1 : v > bottom ? 0.3 : 0.7;
        }
      }
    }
    return { mask, height };
  },

  /** 粉/碎屑：一堆小小的堆 */
  dust: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    const rand = makeRng(`dust|${size}`);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot(x - size * 0.5, (y - size * 0.66) * 1.4) / (size * 0.4);
        if (d < 1 && rand() > d * 0.35) {
          mask[y * size + x] = 1;
          height[y * size + x] = 1 - d * 0.6;
        }
      }
    }
    return { mask, height };
  },

  /** 碎片：不规则的三角 */
  shard: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    const rand = makeRng(`shard|${size}`);
    const tipX = size * (0.4 + rand() * 0.2);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const t = y / (size - 1);
        const halfWidth = t * size * 0.36;
        if (y > size * 0.16 && Math.abs(x - tipX) < halfWidth) {
          mask[y * size + x] = 1;
          height[y * size + x] = 1 - Math.abs(x - tipX) / (halfWidth + 1);
        }
      }
    }
    return { mask, height };
  },

  /** 瓶：瓶身 + 瓶颈 */
  bottle: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot((x - size * 0.5) / (size * 0.3), (y - size * 0.64) / (size * 0.3));
        const neck = Math.abs(x - size * 0.5) < size * 0.1 && y > size * 0.18 && y < size * 0.42;
        if (d <= 1 || neck) {
          mask[y * size + x] = 1;
          height[y * size + x] = d < 0.55 ? 0.95 : 0.55;
        }
      }
    }
    return { mask, height };
  },

  /** 食物：圆团，左上角一个咬口 */
  food: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot(x - size * 0.5, y - size * 0.52) / (size * 0.42);
        const bite = Math.hypot(x - size * 0.82, y - size * 0.28) < size * 0.16;
        if (d <= 1 && !bite) {
          mask[y * size + x] = 1;
          height[y * size + x] = 1 - d * 0.5;
        }
      }
    }
    return { mask, height };
  },

  /** 工具：斜柄 + 顶端一块头（斧/镐都像） */
  tool: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const handle = Math.abs(x - (size * 0.5 - (y - size * 0.5) * 0.55)) < size * 0.09;
        const head = y < size * 0.3 && x > size * 0.3 && x < size * 0.85;
        if ((handle && y > size * 0.2) || head) {
          mask[y * size + x] = 1;
          height[y * size + x] = head ? 0.95 : 0.5;
        }
      }
    }
    return { mask, height };
  },

  /** 方块图标：等轴立方体（物品栏里最常见的形状） */
  cube: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    const s = size;
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const u = x / s;
        const v = y / s;
        // 上面菱形 + 左右两个面
        const topA = v < 0.25 && Math.abs(u - 0.5) < 0.5 - Math.abs(v - 0.12) * 1.6;
        const left = v > 0.25 && v < 0.85 && u > 0.1 && u < 0.5 && u > 0.1 + (v - 0.25) * 0.55;
        const right = v > 0.25 && v < 0.85 && u >= 0.5 && u < 0.9 && u < 0.9 - (v - 0.25) * 0.55;
        if (topA || left || right) {
          mask[y * size + x] = 1;
          height[y * size + x] = topA ? 1 : right ? 0.45 : 0.7;
        }
      }
    }
    return { mask, height };
  },

  /** 团块：没有具体形状时的默认（圆形带描边） */
  blob: (size) => {
    const mask = new Uint8Array(size * size);
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2) / (size * 0.42);
        if (d <= 1) {
          mask[y * size + x] = 1;
          height[y * size + x] = 1 - d * 0.55;
        }
      }
    }
    return { mask, height };
  },
};

/**
 * 每种图案的浮雕量。
 *
 * 石头/圆石靠浮雕出棱；砖、木板、地砖、棋盘是「平的」，
 * 一浮雕反而把整齐的边弄花了 —— 所以这些给 0。
 */
const EMBOSS = {
  brick: 0, planks: 0.25, tiles: 0.15, checker: 0, fabric: 0.2,
  glass: 0, metal: 0.5, leaves: 0.6, crystal: 0.8,
};

/** 图案与形状的目录，界面上的下拉框直接读它。 */
const PATTERNS = [
  { id: 'stone', name: '石头', kinds: ['block'] },
  { id: 'cobble', name: '圆石', kinds: ['block'] },
  { id: 'brick', name: '砖', kinds: ['block'] },
  { id: 'planks', name: '木板', kinds: ['block'] },
  { id: 'log_side', name: '原木（侧面）', kinds: ['block'] },
  { id: 'log_top', name: '原木（截面）', kinds: ['block'] },
  { id: 'leaves', name: '树叶（带镂空）', kinds: ['block'] },
  { id: 'ore', name: '矿石（石头包矿脉）', kinds: ['block'] },
  { id: 'sand', name: '沙子', kinds: ['block'] },
  { id: 'dirt', name: '泥土', kinds: ['block'] },
  { id: 'metal', name: '金属', kinds: ['block'] },
  { id: 'crystal', name: '水晶', kinds: ['block'] },
  { id: 'fabric', name: '布', kinds: ['block'] },
  { id: 'tiles', name: '地砖', kinds: ['block'] },
  { id: 'checker', name: '棋盘', kinds: ['block', 'gui'] },
  { id: 'glass', name: '玻璃（透明）', kinds: ['block'] },
  { id: 'noise', name: '纯噪声', kinds: ['block', 'gui'] },
];

const SHAPE_LIST = [
  { id: 'cube', name: '方块图标（立方体）', kinds: ['item'] },
  { id: 'gem', name: '宝石', kinds: ['item'] },
  { id: 'ingot', name: '锭', kinds: ['item'] },
  { id: 'dust', name: '粉 / 屑', kinds: ['item'] },
  { id: 'shard', name: '碎片', kinds: ['item'] },
  { id: 'bottle', name: '瓶', kinds: ['item'] },
  { id: 'food', name: '食物', kinds: ['item'] },
  { id: 'tool', name: '工具', kinds: ['item'] },
  { id: 'blob', name: '团块（默认）', kinds: ['item'] },
];

/** 提示词 → 图案。中文关键词优先，认不出来就按哈希挑一个稳定的。 */
const PATTERN_HINTS = [
  { pattern: 'cobble', keys: ['圆石', '鹅卵石', '碎石', 'cobble', 'gravel'] },
  { pattern: 'brick', keys: ['砖', 'brick', 'masonry'] },
  { pattern: 'planks', keys: ['木板', '地板', 'plank', 'board', 'deck'] },
  { pattern: 'log_top', keys: ['年轮', '截面', '木顶', 'log top', 'rings'] },
  { pattern: 'log_side', keys: ['原木', '树干', '竖纹', 'log', 'trunk', 'bark'] },
  { pattern: 'leaves', keys: ['树叶', '叶子', '藤', 'leaf', 'leaves', 'foliage'] },
  { pattern: 'ore', keys: ['矿', '矿石', 'ore', 'vein'] },
  { pattern: 'sand', keys: ['沙', 'sand', 'desert'] },
  { pattern: 'dirt', keys: ['泥', '土', 'dirt', 'soil', 'mud'] },
  { pattern: 'metal', keys: ['金属', '钢', '铁', '钢锭', 'metal', 'steel', 'iron'] },
  { pattern: 'crystal', keys: ['水晶', '晶体', '宝石块', 'crystal', 'gem block'] },
  { pattern: 'fabric', keys: ['布', '帆布', 'fabric', 'cloth', 'wool', 'cloth'] },
  { pattern: 'tiles', keys: ['地砖', '瓦', '方砖', 'tile', 'tiles'] },
  { pattern: 'checker', keys: ['棋盘', '格子', 'checker'] },
  { pattern: 'glass', keys: ['玻璃', 'glass', 'window'] },
  { pattern: 'stone', keys: ['石', '岩', 'stone', 'rock', 'slate'] },
];

const SHAPE_HINTS = [
  { shape: 'gem', keys: ['宝石', '水晶', '钻石', 'gem', 'crystal', 'jewel', 'diamond'] },
  { shape: 'ingot', keys: ['锭', 'ingot', 'bar'] },
  { shape: 'dust', keys: ['粉', '尘', 'dust', 'powder'] },
  { shape: 'shard', keys: ['碎片', '尖', 'shard', 'fragment', 'spike'] },
  { shape: 'bottle', keys: ['瓶', '药水', '药', 'bottle', 'potion', 'flask'] },
  { shape: 'food', keys: ['食物', '果', '肉', '面包', 'food', 'apple', 'meat', 'bread'] },
  { shape: 'tool', keys: ['剑', '镐', '斧', '锹', '锄', '工具', 'sword', 'pickaxe', 'axe', 'shovel', 'tool'] },
  { shape: 'cube', keys: ['方块', '块', 'block', 'cube'] },
];

function pickByHints(text, table, fallbackList, seed) {
  const lower = String(text || '').toLowerCase();
  let best = null;
  let bestScore = 0;
  for (const row of table) {
    const score = row.keys.reduce((n, k) => (lower.includes(k.toLowerCase()) ? n + k.length : n), 0);
    if (score > bestScore) { best = row; bestScore = score; }
  }
  if (best) return best.pattern || best.shape;
  const rand = makeRng(`pick|${seed}|${lower}`);
  return fallbackList[Math.floor(rand() * fallbackList.length)];
}

function pickPattern(prompt, kind, seed = 0) {
  const list = PATTERNS.filter((p) => p.kinds.includes(kind)).map((p) => p.id);
  return pickByHints(prompt, PATTERN_HINTS, list, seed);
}

function pickShape(prompt, seed = 0) {
  return pickByHints(prompt, SHAPE_HINTS, SHAPE_LIST.map((s) => s.id), seed);
}

/* ------------------------------------------------------------------ 组装 */

/**
 * 把高度场 + 色阶画成一张图。
 * @param {object} o
 * @param {Float32Array} o.height
 * @param {Uint8Array} [o.mask]     物品形状；给了就按遮罩抠透明
 * @param {Uint8Array} [o.alpha]    逐像素 alpha（树叶/玻璃）
 * @param {string[][]|number[][]} o.steps  色阶（hex 或 rgb）
 */
function paint({ width = 16, height = 16, field, mask, alpha, steps, invert = false, light = 0.55 }) {
  const img = { width, height, data: Buffer.alloc(width * height * 4) };
  const levels = steps.length;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const di = i * 4;
      if (mask && !mask[i]) continue;
      if (alpha && !alpha[i]) continue;
      let v = field[i];
      if (invert) v = 1 - v;
      // 左上打光：越靠左上越亮，再叠加一点浮雕感
      const bias = light * (1 - (x + y) / (width + height));
      const idx = Math.max(0, Math.min(levels - 1, Math.round((v * 0.82 + bias * 0.18) * (levels - 1))));
      const c = steps[idx];
      img.data[di] = c[0]; img.data[di + 1] = c[1]; img.data[di + 2] = c[2];
      img.data[di + 3] = alpha && alpha[i] ? alpha[i] : 255;
    }
  }
  return img;
}

/** 给物品描一圈暗边 —— 像素画里没有描边的东西看着是模糊的。 */
function outline(img, mask, dark) {
  if (!mask) return img;
  const { width, height } = img;
  const copy = Buffer.from(img.data);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) return true;
        return !mask[ny * width + nx];
      });
      if (edge) {
        const di = i * 4;
        img.data[di] = dark[0];
        img.data[di + 1] = dark[1];
        img.data[di + 2] = dark[2];
        img.data[di + 3] = copy[di + 3];
      }
    }
  }
  return img;
}

/**
 * 画一张贴图。
 *
 * @param {object} o
 * @param {'block'|'item'|'gui'} o.kind
 * @param {string} [o.pattern]   block 用：图案 id
 * @param {string} [o.shape]     item 用：形状 id
 * @param {string} o.base        主色 #rrggbb
 * @param {string} o.shade
 * @param {string} o.light
 * @param {number} [o.size]
 * @param {number} [o.colors]    色阶档数（像素画的色数）
 * @param {number|string} [o.seed]
 * @param {string} [o.prompt]    没有 pattern/shape 时用它挑
 */
function drawTexture({
  kind = 'item', pattern, shape, size = 16, colors = 5, seed = 0,
  base = '#8b8b8b', shade = '#4a4a4a', light = '#c8c8c8', prompt = '',
} = {}) {
  const steps = ramp(shade, base, light, Math.max(3, Math.min(9, colors)));
  const id = String(seed);

  if (kind === 'item' || kind === 'gui') {
    const sid = shape || pickShape(prompt, id);
    const maker = SHAPES[sid] || SHAPES.blob;
    const { mask, height } = maker(size);
    // 形状给出「哪里高哪里低」，噪声给出「这一张和上一张的差别」。
    // 只用形状的话，同一句话画出来的候选图会一模一样。
    const grain = fbm(size, id, { octaves: 2, baseCells: Math.max(2, Math.round(size / 4)), gain: 0.55 });
    const shaped = Float32Array.from(height);
    const mixed = new Float32Array(shaped.length);
    for (let i = 0; i < shaped.length; i += 1) mixed[i] = shaped[i] * 0.65 + grain[i] * 0.35;
    const field = normalize(mixed);
    const img = paint({ width: size, height: size, field, mask, steps });
    outline(img, mask, steps[0]);
    return { img, shape: sid, pattern: null };
  }

  const pid = pattern || pickPattern(prompt, 'block', id);
  const maker = HEIGHT[pid] || HEIGHT.stone;
  const raw = maker(size, crypto.createHash('md5').update(id).digest().readUInt32LE(0));
  const field = raw.h ? raw.h : raw;
  const alpha = raw.alpha;
  const embossed = emboss(field, size, EMBOSS[pid] ?? 1.3);
  const vein = raw.vein;
  let painted = paint({ width: size, height: size, field: normalize(embossed), alpha, steps });
  if (vein) {
    // 矿脉单独用色阶顶端两档，才不会被石头吃掉
    for (let i = 0; i < vein.length; i += 1) {
      if (!vein[i]) continue;
      const c = steps[steps.length - 1];
      painted.data[i * 4] = c[0];
      painted.data[i * 4 + 1] = c[1];
      painted.data[i * 4 + 2] = c[2];
      painted.data[i * 4 + 3] = 255;
    }
  }
  return { img: painted, shape: null, pattern: pid };
}

module.exports = {
  makeRng, hash2, valueNoise, fbm, ramp, hexToRgb, rgbToHex,
  extractPalette, snapToPalette, ditherToPalette, emboss, worley,
  HEIGHT, SHAPES, PATTERNS, SHAPE_LIST, pickPattern, pickShape,
  paint, outline, drawTexture, normalize,
};
