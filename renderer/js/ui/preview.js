/**
 * 预览弹层：贴图 / 模型 JSON / bbmodel / jar / 代码。
 *
 * bbmodel 用 canvas 画一个等轴投影 —— 不引 three.js（那会让安装包大十几 MB），
 * 对「一眼看出这是个什么形状」这件事，三面等轴投影已经够了。
 */
import { el, clear, fmtSize, baseName, assetURL } from '../lib/dom.js';

export class Preview {
  constructor({ onSave } = {}) {
    this.modal = document.getElementById('previewModal');
    this.title = document.getElementById('previewTitle');
    this.body = document.getElementById('previewBody');
    this.meta = document.getElementById('previewMeta');
    this.saveBtn = document.getElementById('previewSave');
    this.onSave = onSave || (() => {});
    this.current = null;

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(); });
    this.saveBtn.addEventListener('click', () => {
      if (this.current) this.onSave(this.current);
    });
  }

  close() {
    this.modal.hidden = true;
    clear(this.body);
    this.current = null;
  }

  async open(projectId, file) {
    this.current = file;
    this.modal.hidden = false;
    this.title.textContent = baseName(file.path);
    this.meta.textContent = `${file.path} · ${fmtSize(file.size)}`;
    clear(this.body);
    this.saveBtn.hidden = false;

    const dot = file.path.lastIndexOf('.');
    const ext = dot >= 0 ? file.path.slice(dot + 1).toLowerCase() : '';

    if (ext === 'png') return this.showTexture(projectId, file);
    if (ext === 'bbmodel') return this.showBBModel(projectId, file);
    if (ext === 'jar' || ext === 'mcaddon' || ext === 'zip' || ext === 'mcpack') return this.showBinary(file);
    return this.showText(projectId, file);
  }

  async showTexture(projectId, file) {
    const wrap = el('div', 'preview-canvas-wrap');
    const img = document.createElement('img');
    img.src = assetURL(projectId, file.path);
    img.style.imageRendering = 'pixelated';
    img.style.maxWidth = '420px';
    img.style.maxHeight = '420px';
    const canvas = document.createElement('canvas');
    canvas.className = 'preview-canvas';
    const info = el('span', 'hint');
    img.onload = () => {
      // 按整数倍放大，像素画才不糊
      const scale = Math.max(1, Math.min(12, Math.floor(420 / Math.max(img.naturalWidth, 1))));
      canvas.width = img.naturalWidth * scale;
      canvas.height = img.naturalHeight * scale;
      canvas.style.width = `${canvas.width}px`;
      canvas.style.height = `${canvas.height}px`;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      // 网格线（每像素一格）
      ctx.strokeStyle = 'rgba(0,0,0,.08)';
      ctx.lineWidth = 1;
      for (let x = 0; x < img.naturalWidth; x += 1) {
        ctx.beginPath();
        ctx.moveTo(x * scale + 0.5, 0);
        ctx.lineTo(x * scale + 0.5, canvas.height);
        ctx.stroke();
      }
      for (let y = 0; y < img.naturalHeight; y += 1) {
        ctx.beginPath();
        ctx.moveTo(0, y * scale + 0.5);
        ctx.lineTo(canvas.width, y * scale + 0.5);
        ctx.stroke();
      }
      const frames = img.naturalHeight % img.naturalWidth === 0 ? img.naturalHeight / img.naturalWidth : 1;
      info.textContent = `${img.naturalWidth}×${img.naturalHeight}${frames > 1 ? ` · 动画 ${frames} 帧` : ''}`;
    };
    img.onerror = () => { info.textContent = '这张图加载失败'; };
    wrap.append(canvas, info);
    this.body.appendChild(wrap);
  }

  async showText(projectId, file) {
    try {
      const res = await window.api.assets.read(projectId, file.path);
      if (!res.ok) throw new Error(res.error);
      const pre = el('pre', 'preview-code', res.data.content);
      this.body.appendChild(pre);
    } catch (err) {
      this.body.appendChild(el('p', 'hint', `这个文件看不了：${err.message}`));
      this.saveBtn.hidden = true;
    }
  }

  showBinary(file) {
    const box = el('div', 'preview-canvas-wrap');
    box.appendChild(el('div', null, file.ext === 'jar' || file.ext === 'mcaddon' ? '📦' : '🗜'));
    box.lastChild.style.fontSize = '64px';
    box.appendChild(el('p', 'hint', file.ext === 'mcaddon'
      ? '把 .mcaddon 双击导入 Minecraft 即可。'
      : '这是编译产物。点「另存为」放到 mods 文件夹里。'));
    this.body.appendChild(box);
  }

  async showBBModel(projectId, file) {
    try {
      const res = await window.api.assets.read(projectId, file.path);
      if (!res.ok) throw new Error(res.error);
      const data = JSON.parse(res.data.content);
      const canvas = document.createElement('canvas');
      canvas.className = 'preview-3d';
      canvas.width = 640;
      canvas.height = 480;
      this.body.appendChild(canvas);
      drawIsometric(canvas, data);
    } catch (err) {
      this.body.appendChild(el('p', 'hint', `模型打不开：${err.message}`));
    }
  }
}

/** 等轴投影：把 bbmodel 里的立方体按画家算法画三面。 */
export function drawIsometric(canvas, model) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const cubes = (model.elements || []).filter((e) => e.from && e.to);
  if (!cubes.length) {
    ctx.fillStyle = '#8a94a3';
    ctx.font = '16px system-ui';
    ctx.fillText('这个模型里没有立方体', 20, 40);
    return;
  }
  const all = cubes.flatMap((c) => [c.from, c.to]);
  const minX = Math.min(...all.map((p) => p[0]));
  const maxX = Math.max(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1]));
  const maxY = Math.max(...all.map((p) => p[1]));
  const minZ = Math.min(...all.map((p) => p[2]));
  const maxZ = Math.max(...all.map((p) => p[2]));
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1);
  const scale = Math.min(canvas.width, canvas.height) / (span * 2.1);
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;

  const project = (x, y, z) => {
    const px = (x - minX - (maxX - minX) / 2) - (z - minZ - (maxZ - minZ) / 2);
    const py = (y - minY - (maxY - minY) / 2) - ((x - minX) + (z - minZ)) / 2 + (maxZ - minZ) / 2;
    return [cx + px * scale * 1.4, cy - py * scale * 1.4];
  };

  // 按 z 深度排序，远的先画
  const sorted = [...cubes].sort((a, b) => (b.from[2] + b.to[2]) / 2 - (a.from[2] + a.to[2]) / 2);

  for (const cube of sorted) {
    const [x0, y0, z0] = cube.from;
    const [x1, y1, z1] = cube.to;
    const faces = [
      { pts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], tone: 1 },
      { pts: [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], tone: 0.82 },
      { pts: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], tone: 1.18 },
    ];
    for (const face of faces) {
      ctx.beginPath();
      face.pts.forEach((p, i) => {
        const [px, py] = project(...p);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      const shade = Math.round(150 * face.tone);
      ctx.fillStyle = `rgba(${shade}, ${Math.round(shade * 0.9)}, ${Math.round(shade * 0.75)}, 0.95)`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.22)';
      ctx.stroke();
    }
  }
}

/**
 * 每种方块形态的「盒子近似」。
 *
 * 真正的形状由原版 parent 决定（台阶是斜的、栅栏会连接），这里只取最朴素的
 * 那一种站姿 —— 目的是让人一眼看出「这是台阶还是柱子」，不是像素级还原。
 * 坐标都是 0..16，跟模型文件同一套。
 */
export const SHAPE_BOXES = {
  cube_all: [[0, 0, 0, 16, 16, 16]],
  cube_bottom_top: [[0, 0, 0, 16, 16, 16]],
  cube_column: [[0, 0, 0, 16, 16, 16]],
  cube_column_horizontal: [[0, 0, 0, 16, 16, 16]],
  orientable: [[0, 0, 0, 16, 16, 16]],
  orientable_with_bottom: [[0, 0, 0, 16, 16, 16]],
  stairs: [[0, 0, 0, 16, 8, 16], [0, 8, 8, 16, 16, 16]],
  slab: [[0, 0, 0, 16, 8, 16]],
  fence: [[6, 0, 6, 10, 16, 10], [6, 4, 0, 10, 7, 16], [6, 10, 0, 10, 13, 16]],
  wall: [[4, 0, 4, 12, 16, 12]],
  pane: [[7, 0, 7, 9, 16, 9]],
  cross: [[0, 0, 7, 16, 16, 9], [7, 0, 0, 9, 16, 16]],
  tinted_cross: [[0, 0, 7, 16, 16, 9], [7, 0, 0, 9, 16, 16]],
  carpet: [[0, 0, 0, 16, 1, 16]],
  trapdoor: [[0, 0, 0, 16, 3, 16]],
  torch: [[7, 0, 7, 9, 10, 9]],
  button: [[5, 0, 6, 11, 2, 10]],
  pressure_plate: [[1, 0, 1, 15, 1, 15]],
  cactus: [[1, 0, 1, 15, 16, 15]],
  rail: [[0, 0, 0, 16, 1, 16]],
};

/** 每个面优先从哪些贴图槽取图。 */
const FACE_SLOTS = {
  up: ['top', 'end', 'all', 'texture', 'pane', 'cross', 'wool', 'torch', 'rail', 'wall', 'side'],
  side: ['side', 'all', 'texture', 'front', 'pane', 'cross', 'wool', 'torch', 'rail', 'wall'],
};

function pickSlot(slots, face) {
  for (const key of FACE_SLOTS[face]) {
    if (slots[key]) return slots[key];
  }
  return null;
}

/**
 * 用真实贴图画的等轴预览。
 *
 * 不引 three.js（安装包会胖十几 MB）：把每个可见面当成一个平行四边形，
 * 用 setTransform 把贴图贴上去，再加上明暗——这已经足够判断「花色对不对」。
 *
 * @param {HTMLCanvasElement} canvas
 * @param {object} o
 * @param {string} o.shape
 * @param {Record<string, HTMLImageElement>} o.textures  槽 → 已加载的图片
 */
export function drawShapePreview(canvas, { shape = 'cube_all', textures = {} } = {}) {
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const boxes = SHAPE_BOXES[shape] || SHAPE_BOXES.cube_all;
  const k = Math.min(canvas.width, canvas.height) / 46;
  const cx = canvas.width / 2;
  const cy = canvas.height / 2 + 16;
  const project = (x, y, z) => [cx + (x - z) * 0.866 * k, cy + ((x + z) * 0.5 - y) * k];

  // 远（z 小）→ 近（z 大）；同深度先画低的
  const ordered = [...boxes].sort((a, b) => (a[2] + a[5]) - (b[2] + b[5]) || a[1] - b[1]);

  for (const [x0, y0, z0, x1, y1, z1] of ordered) {
    const faces = [
      { face: 'up', A: [x0, y1, z1], U: [x1 - x0, 0, 0], V: [0, 0, z0 - z1], dim: 0 },
      { face: 'side', A: [x1, y1, z1], U: [0, 0, z0 - z1], V: [0, y0 - y1, 0], dim: 0.2 },
      { face: 'side', A: [x1, y1, z1], U: [x0 - x1, 0, 0], V: [0, y0 - y1, 0], dim: 0.36 },
    ];
    for (const f of faces) {
      const p0 = project(...f.A);
      const p1 = project(f.A[0] + f.U[0], f.A[1] + f.U[1], f.A[2] + f.U[2]);
      const p2 = project(f.A[0] + f.V[0], f.A[1] + f.V[1], f.A[2] + f.V[2]);
      const p3 = project(f.A[0] + f.U[0] + f.V[0], f.A[1] + f.U[1] + f.V[1], f.A[2] + f.U[2] + f.V[2]);

      const tex = textures[pickSlot(textures, f.face)];
      if (tex && tex.complete && tex.naturalWidth) {
        const w = tex.naturalWidth;
        const h = tex.naturalHeight;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(...p0); ctx.lineTo(...p1); ctx.lineTo(...p3); ctx.lineTo(...p2);
        ctx.closePath();
        ctx.clip();
        // 把单位贴图摊到这个平行四边形上
        ctx.setTransform(
          (p1[0] - p0[0]) / w, (p1[1] - p0[1]) / w,
          (p2[0] - p0[0]) / h, (p2[1] - p0[1]) / h,
          p0[0], p0[1],
        );
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tex, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (f.dim) {
          ctx.fillStyle = `rgba(0,0,0,${f.dim})`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.moveTo(...p0); ctx.lineTo(...p1); ctx.lineTo(...p3); ctx.lineTo(...p2);
        ctx.closePath();
        const tone = Math.round(200 * (1 - f.dim * 1.6));
        ctx.fillStyle = `rgb(${tone}, ${tone - 8}, ${tone - 20})`;
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(0,0,0,.16)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
}
