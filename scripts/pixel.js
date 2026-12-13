'use strict';
/**
 * 贴图引擎测试。
 *
 *   node scripts/pixel.js
 *
 * 这里盯的是「画出来的东西到底对不对」：
 *   · 同一个种子必须每次一字节不差（否则界面上的候选和落盘的对不上）；
 *   · 每个图案都得能画、尺寸对、色数受控；
 *   · 噪声类图案的边缘必须接得上（方块贴图靠这个平铺）；
 *   · 结构类图案（砖、木板、棋盘）按结构验，不按肉眼；
 *   · 物品形状必须带透明底和描边。
 *
 * 纯内存计算，不写任何文件。
 */
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pixel = require(path.join(ROOT, 'electron/core/pixel'));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

const PAL = { base: '#8b8b8b', shade: '#4a4a4a', light: '#c8c8c8' };

function draw(opts) {
  return pixel.drawTexture({ ...PAL, size: 16, ...opts }).img;
}

/** 某个通道的像素值。 */
function at(img, x, y, c = 0) {
  return img.data[(y * img.width + x) * 4 + c];
}

function luminance(img, x, y) {
  const i = (y * img.width + x) * 4;
  return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
}

function transparentCount(img) {
  let n = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] === 0) n += 1;
  return n;
}

function main() {
  /* ---------------------------------------------------------- 确定性 */
  const a = Buffer.from(draw({ kind: 'block', pattern: 'stone', seed: 'x' }).data);
  const b = Buffer.from(draw({ kind: 'block', pattern: 'stone', seed: 'x' }).data);
  check('同一个种子两遍出图完全一致', a.equals(b));

  const c = Buffer.from(draw({ kind: 'block', pattern: 'stone', seed: 'y' }).data);
  check('换种子就换一张', !a.equals(c));

  // 界面上的候选种子是 "7#0" 这种字符串。噪声核心里全是 `seed | 0`，
  // 字符串会被默默变成 0 —— 曾经导致「一次出 6 张候选」结果是 6 张一样的。
  const s0 = Buffer.from(draw({ kind: 'item', shape: 'gem', seed: '7#0' }).data);
  const s1 = Buffer.from(draw({ kind: 'item', shape: 'gem', seed: '7#1' }).data);
  check('字符串种子也要真的换图（物品）', !s0.equals(s1));
  const b0 = Buffer.from(draw({ kind: 'block', pattern: 'stone', seed: '0#0' }).data);
  const b1 = Buffer.from(draw({ kind: 'block', pattern: 'stone', seed: '0#1' }).data);
  check('字符串种子也要真的换图（方块）', !b0.equals(b1));

  /* ---------------------------------------------------------- 图案 */
  const blockPatterns = pixel.PATTERNS.filter((p) => p.kinds.includes('block'));
  let allOk = true;
  const broken = [];
  for (const p of blockPatterns) {
    try {
      const img = draw({ kind: 'block', pattern: p.id });
      if (img.width !== 16 || img.height !== 16 || img.data.length !== 16 * 16 * 4) {
        allOk = false;
        broken.push(`${p.id}(尺寸)`);
      }
    } catch (err) {
      allOk = false;
      broken.push(`${p.id}(${err.message})`);
    }
  }
  check(`全部 ${blockPatterns.length} 种方块图案都能画出来`, allOk, broken.join(','));

  /* ---------------------------------------------------------- 平铺 */
  // 噪声类：边界跳变不能比内部相邻跳变明显更大，否则贴到游戏里就是一格一格的缝
  const smooth = ['noise', 'stone', 'sand', 'dirt', 'metal', 'crystal', 'cobble', 'fabric', 'log_side', 'log_top', 'leaves'];
  const seamReport = [];
  let seamOk = true;
  for (const id of smooth) {
    const img = draw({ kind: 'block', pattern: id });
    let boundary = 0;
    let inner = 0;
    for (let y = 0; y < 16; y += 1) boundary += Math.abs(luminance(img, 0, y) - luminance(img, 15, y));
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 15; x += 1) inner += Math.abs(luminance(img, x, y) - luminance(img, x + 1, y));
    }
    const innerAvg = inner / (16 * 15);
    const boundaryAvg = boundary / 16;
    // 边界允许略大（图案本身在那儿收边），但不能大出一个量级
    const ratio = innerAvg === 0 ? 0 : boundaryAvg / innerAvg;
    seamReport.push(`${id}:${ratio.toFixed(2)}`);
    if (ratio > 3) seamOk = false;
  }
  check('噪声类图案左右边缘接得上（边界跳变 ≤ 内部 3 倍）', seamOk, seamReport.join(' '));

  /* ---------------------------------------------------------- 结构 */
  const brick = draw({ kind: 'block', pattern: 'brick' });
  // 砖缝那一行的亮度应该比砖面低
  const brickSeam = luminance(brick, 4, 0) < luminance(brick, 4, 2);
  check('砖图案有缝（缝比砖面暗）', brickSeam, `${luminance(brick, 4, 0).toFixed(0)} vs ${luminance(brick, 4, 2).toFixed(0)}`);

  const planks = draw({ kind: 'block', pattern: 'planks' });
  const plankSeams = [0, 4, 8, 12].every((y) => luminance(planks, 8, y) < luminance(planks, 8, (y + 2) % 16));
  check('木板图案按板分条（每 4 行一条缝）', plankSeams);

  const checker = draw({ kind: 'block', pattern: 'checker' });
  const checkerDiff = Math.abs(luminance(checker, 1, 1) - luminance(checker, 6, 1)) > 20;
  check('棋盘图案相邻格明暗不同', checkerDiff);

  const tiles = draw({ kind: 'block', pattern: 'tiles' });
  check('地砖图案有缝（第 0 列是缝）', luminance(tiles, 0, 5) < luminance(tiles, 3, 5));

  const leaves = draw({ kind: 'block', pattern: 'leaves' });
  const leafHoles = transparentCount(leaves);
  check('树叶有镂空', leafHoles > 4 && leafHoles < 16 * 16 * 0.6, `${leafHoles} 个透明像素`);

  const glass = draw({ kind: 'block', pattern: 'glass' });
  const glassHoles = transparentCount(glass);
  const glassBorder = at(glass, 0, 0, 3);
  check('玻璃中间透明、四边不透明', glassHoles > 100 && glassBorder === 255, `${glassHoles} 透明`);

  const ore = draw({ kind: 'block', pattern: 'ore' });
  let maxLum = 0;
  let minLum = 255;
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const l = luminance(ore, x, y);
      if (l > maxLum) maxLum = l;
      if (l < minLum) minLum = l;
    }
  }
  check('矿石图案有亮出来的矿脉', maxLum - minLum > 60, `亮度跨度 ${(maxLum - minLum).toFixed(0)}`);

  /* ---------------------------------------------------------- 色数 */
  const stepCounts = [];
  let colorOk = true;
  for (const colors of [4, 5, 7, 9]) {
    const img = draw({ kind: 'block', pattern: 'noise', colors });
    const set = new Set();
    for (let i = 0; i < img.data.length; i += 4) set.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`);
    stepCounts.push(`${colors}档→${set.size}色`);
    // 允许抖动/光照带来几档出入，但不可能超过档数太多
    if (set.size > colors + 3 || set.size < 2) colorOk = false;
  }
  check('色数受控（颜色数跟着档数走）', colorOk, stepCounts.join(' '));

  /* ---------------------------------------------------------- 物品形状 */
  const shapeReport = [];
  let shapeOk = true;
  for (const s of pixel.SHAPE_LIST) {
    const img = draw({ kind: 'item', shape: s.id });
    const holes = transparentCount(img);
    // 中心要有东西，边缘要空
    const center = at(img, 8, 8, 3);
    const corner = at(img, 0, 0, 3);
    const good = center === 255 && corner === 0 && holes > 30;
    if (!good) {
      shapeOk = false;
      shapeReport.push(`${s.id}(中心${center}/角${corner}/空${holes})`);
    }
  }
  check('物品形状都是「中间实、边角空」', shapeOk, shapeReport.join(','));

  const gem = draw({ kind: 'item', shape: 'gem' });
  const gemEdge = at(gem, 8, 0, 3) === 0 && at(gem, 8, 15, 3) === 0;
  check('宝石形状上下都不是满格（有轮廓）', gemEdge);

  const blobDark = (() => {
    const img = draw({ kind: 'item', shape: 'blob' });
    // 描边：最上面那一行不透明像素明显比中心暗
    let topPixel = null;
    for (let y = 0; y < 16 && !topPixel; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        if (at(img, x, y, 3) === 255) { topPixel = luminance(img, x, y); break; }
      }
    }
    return topPixel !== null && topPixel < luminance(img, 8, 8);
  })();
  check('物品描了暗边（顶部不透明像素比中心暗）', blobDark);

  /* ---------------------------------------------------------- 提示词匹配 */
  check('「红宝石」挑出宝石形状', pixel.pickShape('一颗红宝石') === 'gem', pixel.pickShape('一颗红宝石'));
  check('「圆石」挑出圆石图案', pixel.pickPattern('圆石地面', 'block') === 'cobble', pixel.pickPattern('圆石地面', 'block'));
  check('「木板」挑出木板图案', pixel.pickPattern('橡木木板', 'block') === 'planks', pixel.pickPattern('橡木木板', 'block'));
  const hashPick = pixel.pickPattern('完全认不出来的词', 'block');
  check('认不出来也有稳定结果（同输入同图案）', hashPick === pixel.pickPattern('完全认不出来的词', 'block'), hashPick);

  /* ---------------------------------------------------------- 色板 */
  const ramp = pixel.ramp('#000000', '#808080', '#ffffff', 5);
  check('色阶从暗到亮', ramp.length === 5 && luminance({ width: 1, data: Buffer.from([...ramp[0], 255]) }, 0, 0) < luminance({ width: 1, data: Buffer.from([...ramp[4], 255]) }, 0, 0));

  const swatch = { width: 4, height: 1, data: Buffer.from([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]) };
  const pal = pixel.extractPalette(swatch, 8);
  check('从图里提得出主色板', pal.includes('#ff0000') && pal.includes('#0000ff'), pal.join(','));
  check('全透明像素不进色板', !pal.includes('#000000'), pal.join(','));

  const snapped = pixel.ditherToPalette(
    { width: 2, height: 1, data: Buffer.from([120, 130, 140, 255, 120, 130, 140, 255]) },
    [[0, 0, 0], [255, 255, 255]],
  );
  check('抖动后颜色落进给定色板', [0, 255].includes(snapped.data[0]) && [0, 255].includes(snapped.data[4]));

  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((f) => f.name).join('、')}`);
    process.exitCode = 1;
  }
}

main();
