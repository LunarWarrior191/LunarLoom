/**
 * 贴图工坊：不开对话，直接画贴图存进当前工程。
 *
 * 和网站上那个独立的「贴图」入口对应，桌面版做成一个面板：
 *   写一句话 → 选用途/图案/尺寸/色数 → 一次出几张候选 → 挑一张 → 存进工程。
 *
 * 「一次出几张候选」是这个工坊的核心体验：像素画靠的是手气，
 * 出一张不满意就得重说一遍提示词太累了，所以这里一次画 4~9 张摆在旁边挑。
 */
import { el, clear, assetURL } from '../lib/dom.js';
import { call, toast } from '../api.js';

export class TextureWorkshop {
  constructor({ getProject, onSaved } = {}) {
    this.modal = document.getElementById('textureModal');
    this.prompt = document.getElementById('texPrompt');
    this.kind = document.getElementById('texKind');
    this.patternSel = document.getElementById('texPattern');
    this.patternLabel = document.getElementById('texPatternLabel');
    this.size = document.getElementById('texSize');
    this.colors = document.getElementById('texColors');
    this.paletteSel = document.getElementById('texPalette');
    this.count = document.getElementById('texCount');
    this.frames = document.getElementById('texFrames');
    this.pingpong = document.getElementById('texPingpong');
    this.name = document.getElementById('texName');
    this.variants = document.getElementById('texVariants');
    this.preview = document.getElementById('texPreview');
    this.zoomBar = document.getElementById('texZoom');
    this.tiled = document.getElementById('texTiled');
    this.tiledWrap = document.getElementById('texTiledWrap');
    this.hint = document.getElementById('texHint');
    this.go = document.getElementById('texGo');
    this.shuffleBtn = document.getElementById('texShuffle');
    this.getProject = getProject || (() => null);
    this.onSaved = onSaved || (() => {});
    this.busy = false;
    this.options = null;
    this.list = [];
    this.chosen = null;
    this.seedBase = 0;
    this.zoom = 8;
    this.typingTimer = null;
    this.lastText = '';

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.go.addEventListener('click', () => this.generate());
    this.shuffleBtn.addEventListener('click', () => this.refresh(true));
    this.kind.addEventListener('change', () => {
      this.fillPatterns();
      this.updateTiledVisibility();
      this.refresh();
    });
    this.patternSel.addEventListener('change', () => this.refresh());
    this.paletteSel.addEventListener('change', () => this.refresh());
    for (const sel of [this.size, this.colors, this.count]) {
      sel.addEventListener('change', () => this.refresh());
    }
    this.frames.addEventListener('change', () => {
      this.pingpong.disabled = this.frames.value === '1';
    });
    this.preview.addEventListener('click', () => this.cycleZoom());

    this.renderZoom();
    this.updateTiledVisibility();
    this.pingpong.disabled = true;
    this.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.refresh();
    });
    // 停下来 0.7 秒就自动出一批：开着面板写完一句话，图自己就出来了，
    // 不用先去点「换一批」才知道画成什么样。
    this.prompt.addEventListener('input', () => {
      clearTimeout(this.typingTimer);
      this.typingTimer = setTimeout(() => {
        const text = this.prompt.value.trim();
        if (text && text !== this.lastText && !this.modal.hidden) this.refresh();
      }, 700);
    });
  }

  /** 图案（方块）和形状（物品）是两套清单，按用途切。 */
  fillPatterns() {
    const kind = this.kind.value;
    const list = kind === 'item'
      ? (this.options?.shapes || [])
      : (this.options?.patterns || []).filter((p) => p.kinds.includes(kind));
    this.patternLabel.textContent = kind === 'item' ? '形状' : '图案';
    clear(this.patternSel);
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = '自动（按描述挑）';
    this.patternSel.appendChild(auto);
    for (const item of list) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.name;
      this.patternSel.appendChild(opt);
    }
  }

  /** 色板清单：做系列方块时十几块得是一个色系，自动挑容易一块一个色。 */
  fillPalettes() {
    const keep = this.paletteSel.value;
    clear(this.paletteSel);
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = '自动（按描述挑）';
    this.paletteSel.appendChild(auto);
    for (const p of this.options?.palettes || []) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name}（${p.base}）`;
      this.paletteSel.appendChild(opt);
    }
    this.paletteSel.value = keep;
  }

  /** 3×3 平铺只对方块有意义：物品是透明底的单个图标，拼起来看不出什么。 */
  updateTiledVisibility() {
    if (this.tiledWrap) this.tiledWrap.hidden = this.kind.value !== 'block';
  }

  /** 预览倍数按钮：点一下换一档，比「点图猜」好找。 */
  renderZoom() {
    clear(this.zoomBar);
    for (const level of [1, 2, 4, 8, 12]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'zoom-btn';
      btn.dataset.zoom = String(level);
      btn.textContent = `${level}×`;
      btn.classList.toggle('on', level === this.zoom);
      btn.addEventListener('click', () => this.setZoom(level));
      this.zoomBar.appendChild(btn);
    }
  }

  setZoom(level) {
    this.zoom = level;
    for (const btn of this.zoomBar.children) {
      btn.classList.toggle('on', Number(btn.dataset.zoom) === level);
    }
    if (this.chosen) this.drawPreview(this.chosen.dataURL);
  }

  async open() {
    if (!this.getProject()) {
      toast('先打开或新建一个工程', 'err');
      return;
    }
    this.modal.hidden = false;
    if (!this.options) {
      try {
        this.options = await call(window.api.tools.textureOptions);
        this.fillPatterns();
        this.fillPalettes();
      } catch {
        this.options = { patterns: [], shapes: [], palettes: [] };
      }
    }
    this.prompt.focus();
    if (!this.list.length) this.refresh();
  }

  close() {
    this.modal.hidden = true;
  }

  cycleZoom() {
    const levels = [2, 4, 6, 8, 10, 12];
    const next = levels.find((v) => v > this.zoom) ?? levels[0];
    this.setZoom(next);
    this.hint.textContent = `预览放大 ${this.effectiveScale()}×（点图也能换）`;
  }

  /** 实际放大倍数：既受点选倍数影响，也不让它撑出面板。 */
  effectiveScale() {
    const side = Number(this.size.value) || 16;
    const fit = Math.max(2, Math.min(12, Math.floor(360 / side)));
    return Math.min(this.zoom, fit);
  }

  /** 拿当前面板参数去画一批候选。shuffle=true 换一批新的。 */
  async refresh(shuffle = false) {
    if (this.busy) return;
    const project = this.getProject();
    if (!project) return;
    const text = this.prompt.value.trim();
    if (!text) {
      this.hint.textContent = '先写一句要画什么，比如「一颗红宝石」。';
      return;
    }
    if (shuffle) this.seedBase += 100;

    this.busy = true;
    this.shuffleBtn.disabled = true;
    this.go.disabled = true;
    this.hint.textContent = '画图中…';
    try {
      const res = await call(window.api.tools.textureVariants, {
        projectId: project.id,
        prompt: text,
        kind: this.kind.value,
        size: Number(this.size.value),
        pattern: this.patternSel.value || undefined,
        colors: Number(this.colors.value),
        count: Number(this.count.value),
        seedBase: this.seedBase,
        palette: this.paletteSel.value || undefined,
      });
      this.list = res.variants || [];
      this.renderVariants();
      if (this.list[0]) this.select(0);
      this.lastText = text;
      this.hint.textContent = `画好 ${this.list.length} 张，点一张定稿；不满意点「换一批」。下面的小图是 3×3 平铺，方块看接缝用。`;
    } catch (err) {
      this.hint.textContent = `画图失败：${err.message}`;
      toast(`画图失败：${err.message}`, 'err');
    } finally {
      this.busy = false;
      this.shuffleBtn.disabled = false;
      this.go.disabled = false;
    }
  }

  renderVariants() {
    clear(this.variants);
    this.list.forEach((item, i) => {
      const cell = document.createElement('div');
      cell.className = 'variant';
      cell.dataset.index = String(i);
      const canvas = document.createElement('canvas');
      const side = Number(this.size.value);
      canvas.width = side;
      canvas.height = side;
      const img = document.createElement('img');
      img.onload = () => {
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, side, side);
        ctx.drawImage(img, 0, 0, side, side);
      };
      img.src = item.dataURL;
      const label = document.createElement('span');
      label.textContent = `第 ${i + 1} 张`;
      cell.append(canvas, label);
      cell.addEventListener('click', () => this.select(i));
      this.variants.appendChild(cell);
    });
  }

  select(index) {
    this.chosen = this.list[index] || null;
    for (const cell of this.variants.children) {
      cell.classList.toggle('on', cell.dataset.index === String(index));
    }
    if (this.chosen) this.drawPreview(this.chosen.dataURL);
  }

  /** 大图预览：整数倍放大 + 每像素网格 + 棋盘底（透明处看得见）。 */
  drawPreview(dataURL) {
    clear(this.preview);
    const side = Number(this.size.value);
    const canvas = document.createElement('canvas');
    canvas.className = 'preview-canvas';
    const scale = this.effectiveScale();
    canvas.width = side * scale;
    canvas.height = side * scale;
    canvas.style.width = `${canvas.width}px`;
    canvas.style.height = `${canvas.height}px`;
    this.preview.appendChild(canvas);
    const img = document.createElement('img');
    img.onload = () => {
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      // 棋盘：透明区域在深色底上才看得清
      const cellSize = Math.max(4, scale * 2);
      for (let y = 0; y < canvas.height; y += cellSize) {
        for (let x = 0; x < canvas.width; x += cellSize) {
          ctx.fillStyle = ((x / cellSize) + (y / cellSize)) % 2 ? '#e9edf2' : '#d6dce4';
          ctx.fillRect(x, y, cellSize, cellSize);
        }
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = 'rgba(0,0,0,.06)';
      ctx.lineWidth = 1;
      for (let x = 1; x < side; x += 1) {
        ctx.beginPath();
        ctx.moveTo(x * scale + 0.5, 0);
        ctx.lineTo(x * scale + 0.5, canvas.height);
        ctx.stroke();
      }
      for (let y = 1; y < side; y += 1) {
        ctx.beginPath();
        ctx.moveTo(0, y * scale + 0.5);
        ctx.lineTo(canvas.width, y * scale + 0.5);
        ctx.stroke();
      }
      this.drawTiled(img);
    };
    img.src = dataURL;
  }

  /**
   * 3×3 平铺预览。
   *
   * 方块贴图真正的验收标准是「连起来看有没有缝」——单看一张永远看不出来，
   * 所以这里固定画 3×3，接缝只要有一像素的断线就一眼能看见。
   */
  drawTiled(img) {
    const canvas = this.tiled;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const tile = Math.floor(canvas.width / 3);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        ctx.drawImage(img, x * tile, y * tile, tile, tile);
      }
    }
  }

  /** 把选中的那张落盘（带同一个 seed，所以和预览完全一致）。 */
  async generate() {
    if (this.busy) return;
    const project = this.getProject();
    const text = this.prompt.value.trim();
    if (!text) {
      this.hint.textContent = '先写一句要画什么，比如「一颗红宝石」。';
      this.prompt.focus();
      return;
    }
    // 没挑过候选就直接存 = 先画一批、拿第一张。
    // 「说一句话然后点保存」是最顺的用法，不该逼人先点「换一批」。
    if (!this.chosen) {
      await this.refresh();
      if (!this.chosen) return;
    }

    this.busy = true;
    this.go.disabled = true;
    this.go.textContent = '保存中…';
    try {
      const name = this.name.value.trim().replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
      const res = await call(window.api.tools.texture, {
        projectId: project.id,
        prompt: text,
        kind: this.kind.value,
        size: Number(this.size.value),
        pattern: this.patternSel.value || undefined,
        colors: Number(this.colors.value),
        seed: this.chosen.seed,
        frames: Number(this.frames.value) > 1 ? Number(this.frames.value) : undefined,
        pingpong: this.pingpong.checked || undefined,
        palette: this.paletteSel.value || undefined,
        name: name || undefined,
      });
      const rel = res.path;
      this.hint.textContent = `已保存：${rel}`;
      this.onSaved(rel);
      // 用工程里的实物再画一次预览，确认落盘的就是看到的那张
      this.drawPreview(`${assetURL(project.id, rel)}?t=${Date.now()}`);
      toast('贴图已存进工程', 'ok');
    } catch (err) {
      this.hint.textContent = `保存失败：${err.message}`;
      toast(`保存失败：${err.message}`, 'err');
    } finally {
      this.busy = false;
      this.go.disabled = false;
      this.go.textContent = '保存这张';
    }
  }
}
