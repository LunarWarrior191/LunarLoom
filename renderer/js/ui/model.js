/**
 * 建模工坊：不开对话，直接给工程做出一套能放下的方块。
 *
 * 和贴图工坊一个思路，但这里默认是「一整套」：
 * 方块状态 + 全部模型 + 物品模型 +（可选）贴图 + 语言词条，一次写完。
 * 少写一样，方块在游戏里要么紫黑格，要么朝向永远朝北 —— 这正是新手最常踩的坑。
 *
 * 生成用的是 tools/model.js（AI 调 mc_model 也是它），所以界面点出来的和对话里做出来的一致。
 */
import { el, clear, assetURL } from '../lib/dom.js';
import { call, toast } from '../api.js';
import { drawIsometric, drawShapePreview } from './preview.js';

const SUFFIX = { all: '', side: '_side', top: '_top', bottom: '_bottom', end: '_top', front: '_front', texture: '', wall: '', pane: '', edge: '_edge', cross: '', wool: '', torch: '', rail: '' };

export class ModelWorkshop {
  constructor({ getProject, onSaved } = {}) {
    this.modal = document.getElementById('modelModal');
    this.kind = document.getElementById('modelKind');
    this.name = document.getElementById('modelName');
    this.shape = document.getElementById('modelShape');
    this.slotBox = document.getElementById('modelSlotBox');
    this.slots = document.getElementById('modelSlots');
    this.slotHint = document.getElementById('modelSlotHint');
    this.prompt = document.getElementById('modelPrompt');
    this.langName = document.getElementById('modelLangName');
    this.paint = document.getElementById('modelPaint');
    this.lang = document.getElementById('modelLang');
    this.handheld = document.getElementById('modelHandheld');
    this.handheldBox = document.getElementById('modelHandheldBox');
    this.preview = document.getElementById('modelPreview');
    this.files = document.getElementById('modelFiles');
    this.hint = document.getElementById('modelHint');
    this.go = document.getElementById('modelGo');
    this.previewBtn = document.getElementById('modelPreviewBtn');
    this.getProject = getProject || (() => null);
    this.onSaved = onSaved || (() => {});
    this.busy = false;
    this.options = null;
    this.lastSave = null;

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.go.addEventListener('click', () => this.generate());
    this.previewBtn.addEventListener('click', () => this.renderPreview());
    this.name.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.generate(); });
    this.kind.addEventListener('change', () => this.syncFields());
    this.shape.addEventListener('change', () => {
      this.renderSlots();
      this.renderPreview();
    });
    this.name.addEventListener('input', () => this.renderSlots(true));
  }

  async open() {
    if (!this.getProject()) {
      toast('先打开或新建一个工程', 'err');
      return;
    }
    this.modal.hidden = false;
    if (!this.options) {
      try {
        const res = await call(window.api.tools.modelOptions);
        this.options = res;
        clear(this.shape);
        for (const item of res.shapes || []) {
          const opt = document.createElement('option');
          opt.value = item.id;
          opt.textContent = item.name;
          this.shape.appendChild(opt);
        }
      } catch {
        this.options = { shapes: [] };
      }
    }
    this.syncFields();
    this.renderSlots();
    this.renderPreview();
    this.name.focus();
  }

  close() {
    this.modal.hidden = true;
  }

  /** 形态只在「整套 / 方块模型 / 方块状态」里说得上话。 */
  syncFields() {
    const kind = this.kind.value;
    const usesShape = kind === 'set' || kind === 'block' || kind === 'blockstate';
    this.shape.disabled = !usesShape;
    this.slotBox.hidden = !usesShape;
    this.handheldBox.style.display = kind === 'item' ? '' : 'none';
    const isSet = kind === 'set';
    this.paint.disabled = !isSet;
    this.lang.disabled = !isSet;
    this.slotHint.textContent = isSet
      ? '每个面用什么贴图。留空就按「名字 + 面」自动命名，勾了「顺手画贴图」会直接画出来。'
      : '贴图槽只影响模型里引用的名字；自动画贴图、写语言词条只在「一整套方块」时才有。';
    this.renderSlots();
  }

  /** 当前形态要哪些贴图槽，就生成几个输入框。 */
  renderSlots(keepValues = false) {
    const shapeId = this.shape.value;
    const info = (this.options?.shapes || []).find((s) => s.id === shapeId);
    const slotList = info?.slots || ['all'];
    const old = {};
    if (keepValues) {
      for (const input of this.slots.querySelectorAll('input')) old[input.dataset.slot] = input.value;
    }
    const name = this.name.value.trim().replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || 'mymodel';
    clear(this.slots);
    for (const slot of slotList) {
      const wrap = el('label', 'field');
      const label = document.createElement('span');
      label.textContent = slot;
      const input = document.createElement('input');
      input.dataset.slot = slot;
      input.placeholder = `${name}${SUFFIX[slot] ?? `_${slot}`}`;
      const previous = old[slot];
      if (previous !== undefined && previous !== '') input.value = previous;
      input.addEventListener('input', () => { this.lastSave = null; });
      wrap.append(label, input);
      this.slots.appendChild(wrap);
    }
  }

  slotValues() {
    const out = {};
    for (const input of this.slots.querySelectorAll('input')) {
      const value = input.value.trim();
      if (value) out[input.dataset.slot] = value;
    }
    return out;
  }

  async generate() {
    if (this.busy) return;
    const project = this.getProject();
    const raw = this.name.value.trim();
    const name = raw.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
    if (!name) {
      this.hint.textContent = '先给模型起个名字，比如「ruby_block」（小写字母、数字、下划线）。';
      this.name.focus();
      return;
    }

    this.busy = true;
    this.go.disabled = true;
    this.go.textContent = '生成中…';
    this.hint.textContent = '正在写文件…';

    try {
      const kind = this.kind.value;
      const res = await call(window.api.tools.model, {
        projectId: project.id,
        kind,
        name,
        shape: this.kind.value === 'item' ? undefined : this.shape.value,
        form: this.kind.value === 'item' ? undefined : this.shape.value,
        textures: this.slotValues(),
        handheld: this.handheld.value === '1',
        paint: this.paint.checked && !this.paint.disabled,
        lang: this.lang.checked && !this.lang.disabled,
        langName: this.langName.value.trim() || undefined,
        prompt: this.prompt.value.trim() || undefined,
      });
      this.lastSave = res;
      this.hint.textContent = res.content?.split('\n')[0] || `已保存：${res.path}`;

      clear(this.files);
      const list = res.files || [res.path];
      this.files.textContent = list.join('\n');
      this.files.hidden = false;

      if (res.missing && res.missing.length) {
        this.hint.textContent = `写好了，但这些贴图还缺：${res.missing.join('、')}（进游戏是黑白格）`;
      }
      this.renderPreview();
      this.onSaved(res.path);
      toast('模型已存进工程', 'ok');
    } catch (err) {
      this.hint.textContent = `生成失败：${err.message}`;
      toast(`生成失败：${err.message}`, 'err');
    } finally {
      this.busy = false;
      this.go.disabled = false;
      this.go.textContent = '生成并保存';
    }
  }

  /**
   * 预览。
   *
   * 生成过就用工程里真实写出来的贴图（assetURL 读回来的实物），
   * 还没生成就用灰模，让人先看清楚形状。
   */
  renderPreview() {
    const project = this.getProject();
    clear(this.preview);
    const canvas = document.createElement('canvas');
    canvas.className = 'preview-3d';
    this.preview.appendChild(canvas);
    // 按画布自己的布局尺寸定缓冲区，否则会被 CSS 拉伸成一团糊。
    // 量的是 canvas（.preview-3d 已经在 CSS 里定成 100% 宽 + 4:3），
    // 不是外层容器 —— 外层可能被 clamp、也可能是自动高度。
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(360, Math.round(rect.width || 420));
    canvas.height = Math.max(240, Math.round(rect.height || canvas.width * 0.75));
    const kind = this.kind.value;

    if (kind === 'bbmodel' && this.lastSave?.model) {
      drawIsometric(canvas, this.lastSave.model);
      return;
    }
    if (kind === 'item' && this.lastSave?.model) {
      const pre = el('span', 'hint', '物品模型是平面的，物品栏里按贴图显示。');
      this.preview.appendChild(pre);
      canvas.remove();
      return;
    }

    const shapeId = kind === 'elements' || kind === 'bbmodel' ? 'cube_all' : this.shape.value;
    // 把「槽 → 贴图文件」对上：生成后 files 里有真实路径
    const byName = {};
    for (const rel of this.lastSave?.files || []) {
      if (!rel.endsWith('.png')) continue;
      const base = rel.split('/').pop().replace(/\.png$/, '');
      byName[base] = rel;
    }
    const slots = this.lastSave?.slots || this.slotValues();
    const textures = {};
    const pending = [];
    for (const [slot, value] of Object.entries(slots)) {
      const file = byName[value] || byName[`${value}.png`];
      if (!file || !project) continue;
      const img = document.createElement('img');
      img.src = `${assetURL(project.id, file)}?t=${Date.now()}`;
      textures[slot] = img;
      pending.push(new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
      }));
    }
    drawShapePreview(canvas, { shape: shapeId, textures });
    if (pending.length) {
      Promise.all(pending).then(() => drawShapePreview(canvas, { shape: shapeId, textures }));
    }
    if (!pending.length) {
      this.preview.appendChild(el('span', 'hint', '还没有贴图，先用灰模看形状；勾上「顺手把缺的贴图画出来」再生成就有颜色了。'));
    }
  }
}
