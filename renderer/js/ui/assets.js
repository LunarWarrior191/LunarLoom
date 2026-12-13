/**
 * 资产栏。
 *
 * 数据来自主进程扫目录（assets:scan），这里只负责按类别摆。
 * 贴图直接拿工程文件当缩略图（走 mod-asset 协议），点击开预览。
 */
import { el, clear, fmtSize, baseName, assetURL, debounce } from '../lib/dom.js';
import { toast } from '../api.js';

export class AssetsPanel {
  constructor({ onPreview, onBundle, onOpenFolder } = {}) {
    this.root = document.getElementById('assetContent');
    this.count = document.getElementById('assetCount');
    this.bundleBtn = document.getElementById('bundleButton');
    this.panel = document.getElementById('assetsPanel');
    this.onPreview = onPreview || (() => {});
    this.onBundle = onBundle || (() => {});
    this.onOpenFolder = onOpenFolder || (() => {});
    this.scan = null;
    this.projectId = '';
    this.refreshSoon = debounce(() => this.reload(), 400);
    this.bind();
  }

  bind() {
    this.bundleBtn.addEventListener('click', () => this.onBundle());
    document.getElementById('collapseAssets').addEventListener('click', () => this.setOpen(false));
    document.getElementById('openAssets').addEventListener('click', () => this.setOpen(true));
  }

  setOpen(open) {
    this.panel.classList.toggle('collapsed', !open);
    document.getElementById('openAssets').hidden = open;
    this.panel.closest('.project-view').classList.toggle('assets-collapsed', !open);
  }

  setProject(projectId) {
    this.projectId = projectId;
    this.scan = null;
    clear(this.root);
    this.count.textContent = '0 个文件';
    this.bundleBtn.hidden = true;
  }

  async reload() {
    if (!this.projectId) return;
    try {
      const [scanRes, verRes] = await Promise.all([
        window.api.assets.scan(this.projectId),
        window.api.versions.list(this.projectId),
      ]);
      if (scanRes?.ok) this.scan = scanRes.data;
      this.versions = verRes?.ok ? verRes.data : [];
      this.render();
    } catch {
      /* 扫描失败就保持上一屏 */
    }
  }

  render() {
    if (!this.scan) return;
    const { files, groups, total } = this.scan;
    this.count.textContent = `${total} 个文件`;
    this.bundleBtn.hidden = total === 0;
    clear(this.root);

    if (!total) {
      this.root.appendChild(el('p', 'assets-empty', '还没有产物。\nAI 写出代码、贴图和模型后会出现在这里。'));
    } else {
      const order = ['jar', 'package', 'texture', 'model', 'recipe', 'lang', 'code'];
      const sorted = [...groups].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

      for (const group of sorted) {
        const items = files.filter((f) => f.group === group.id).slice(0, 60);
        const box = el('div', 'asset-group');
        const head = el('h3', null, group.name);
        head.appendChild(el('span', null, ` ${group.count}`));
        box.appendChild(head);
        const tiles = el('div', 'asset-tiles');
        for (const file of items) tiles.appendChild(this.tile(file));
        box.appendChild(tiles);
        this.root.appendChild(box);
      }
    }

    this.root.appendChild(this.versionsBlock());
  }

  /** 历史版本：每次开工前自动存一版，用户可以随时退回去。 */
  versionsBlock() {
    const box = el('div', 'asset-group');
    const head = el('h3', null, '历史版本');
    head.appendChild(el('span', null, ` ${(this.versions || []).length}`));
    box.appendChild(head);

    const actions = el('div', 'chip-row');
    const save = el('button', 'chip', '存一版');
    save.type = 'button';
    save.addEventListener('click', async () => {
      const res = await window.api.versions.snapshot(this.projectId, '手动保存');
      if (res.ok) { toast('已存一版'); this.reload(); } else toast(`失败：${res.error}`, 'err');
    });
    actions.appendChild(save);
    box.appendChild(actions);

    if (!this.versions?.length) {
      box.appendChild(el('p', 'hint', '还没有历史版本。每次让 AI 开工前会自动存一份。'));
      return box;
    }

    const list = el('div', 'asset-tiles');
    for (const version of this.versions.slice(0, 8)) {
      const row = el('div', 'asset-tile');
      row.style.cursor = 'default';
      const meta = el('div', 'asset-meta');
      meta.append(
        el('div', 'asset-name', version.label || '快照'),
        el('div', 'asset-sub', `${new Date(version.at).toLocaleString('zh-CN')} · ${fmtSize(version.size || 0)}`),
      );
      const btn = el('button', 'chip', '恢复');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        if (!window.confirm('恢复这一版会覆盖当前源码（当前状态会先存一份），继续？')) return;
        const res = await window.api.versions.restore(this.projectId, version.name);
        if (res.ok) { toast('已恢复'); this.reload(); } else toast(`恢复失败：${res.error}`, 'err');
      });
      row.append(el('div', 'asset-thumb', '🕘'), meta, btn);
      list.appendChild(row);
    }
    box.appendChild(list);
    return box;
  }

  tile(file) {
    const btn = el('button', 'asset-tile');
    btn.type = 'button';
    const thumb = el('div', 'asset-thumb');
    if (file.ext === 'png') {
      const img = document.createElement('img');
      img.src = assetURL(this.projectId, file.path);
      img.width = 28;
      img.height = 28;
      img.style.imageRendering = 'pixelated';
      img.onerror = () => { img.remove(); thumb.textContent = '🖼'; };
      thumb.appendChild(img);
    } else {
      thumb.textContent = iconFor(file.group);
    }
    const meta = el('div', 'asset-meta');
    meta.append(
      el('div', 'asset-name', baseName(file.path)),
      el('div', 'asset-sub', shorten(file.path, 34)),
    );
    btn.append(thumb, meta, el('span', 'go', '›'));
    btn.title = `${file.path}\n${fmtSize(file.size)}`;
    btn.addEventListener('click', () => this.onPreview(file));
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.onOpenFolder(file.path);
    });
    return btn;
  }
}

function iconFor(group) {
  return { jar: '📦', package: '🗜', texture: '🎨', model: '🧊', code: '📄', recipe: '📜', lang: '🌐', sound: '🔊' }[group] || '•';
}

function shorten(path, max) {
  if (path.length <= max) return path;
  return `…${path.slice(-max + 1)}`;
}