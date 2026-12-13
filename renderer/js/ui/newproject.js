/**
 * 新建工程弹层。
 *
 * 版本列表来自 mc/targets.data.json（120 条，和网站同一份矩阵），选完版本再选加载器；
 * 不支持的组合直接置灰，避免创建出一个编译不了的工程。
 */
import { el, clear } from '../lib/dom.js';

const LOADER_NAME = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', bedrock: '基岩版附加包' };
const LOADER_NOTE = {
  fabric: '装 mod 最轻',
  forge: '老牌，整合包多',
  neoforge: '1.20.2+ 新版',
  bedrock: '手机/主机版，免编译',
};

export class NewProjectModal {
  constructor({ onCreate } = {}) {
    this.modal = document.getElementById('newModal');
    this.nameInput = document.getElementById('newName');
    this.modidInput = document.getElementById('newModid');
    this.packageInput = document.getElementById('newPackage');
    this.grid = document.getElementById('versionGrid');
    this.loaderRow = document.getElementById('loaderRow');
    this.hint = document.getElementById('newHint');
    this.go = document.getElementById('newGo');
    this.onCreate = onCreate || (() => {});

    this.families = [];
    this.family = null;
    this.loader = null;
    this.creating = false;

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.go.addEventListener('click', () => this.submit());
    this.nameInput.addEventListener('input', () => {
      if (!this.modidTouched) {
        this.modidInput.value = suggestModid(this.nameInput.value);
        this.packageInput.value = this.modidInput.value ? `com.example.${this.modidInput.value}` : '';
      }
    });
    this.modidInput.addEventListener('input', () => {
      this.modidTouched = this.modidInput.value.length > 0;
      if (!this.packageTouched) {
        this.packageInput.value = this.modidInput.value ? `com.example.${this.modidInput.value}` : '';
      }
    });
    this.packageInput.addEventListener('input', () => { this.packageTouched = true; });
    this.nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.submit(); });
  }

  close() {
    this.modal.hidden = true;
  }

  async open() {
    this.modal.hidden = false;
    this.creating = false;
    this.go.disabled = false;
    this.go.textContent = '创建并开始';
    this.nameInput.value = '';
    this.modidInput.value = '';
    this.packageInput.value = '';
    this.modidTouched = false;
    this.packageTouched = false;
    if (!this.families.length) {
      const res = await window.api.targets.families();
      this.families = res.ok ? res.data : [];
    }
    // 默认挑一个稳定且常见的版本：优先 1.21.x 里最新的一档
    if (!this.family) {
      this.family = this.families.find((f) => f.family.startsWith('1.21')) || this.families[0];
      this.loader = 'fabric';
    }
    this.renderVersions();
    this.renderLoaders();
    setTimeout(() => this.nameInput.focus(), 60);
  }

  renderVersions() {
    clear(this.grid);
    for (const item of this.families) {
      const btn = el('button', `version-pill${item.family === this.family?.family ? ' on' : ''}`);
      btn.type = 'button';
      btn.append(el('span', null, item.family === 'bedrock' ? '基岩版' : item.family));
      btn.append(el('small', null, item.family === 'bedrock' ? '免编译' : `JDK ${item.java}`));
      if (item.readiness === 'experimental') btn.title = '这个版本上游刚放出，可能需要多试几次';
      btn.addEventListener('click', () => {
        this.family = item;
        const available = item.loaders.map((l) => l.loader);
        if (!available.includes(this.loader)) this.loader = available[0];
        this.renderVersions();
        this.renderLoaders();
      });
      this.grid.appendChild(btn);
    }
  }

  renderLoaders() {
    clear(this.loaderRow);
    const loaders = this.family?.loaders || [];
    for (const item of loaders) {
      const btn = el('button', `loader-btn${item.loader === this.loader ? ' on' : ''}`);
      btn.type = 'button';
      btn.append(el('b', null, LOADER_NAME[item.loader] || item.loader));
      btn.append(el('small', null, LOADER_NOTE[item.loader] || ''));
      if (item.readiness === 'experimental') btn.title = item.note || '';
      btn.addEventListener('click', () => {
        this.loader = item.loader;
        this.renderLoaders();
      });
      this.loaderRow.appendChild(btn);
    }
    const picked = loaders.find((l) => l.loader === this.loader);
    this.hint.textContent = picked?.note
      ? picked.note
      : 'Fabric 最轻，适合先跑通；Forge 老牌整合包多；NeoForge 是 1.20.2 之后的新版。';
  }

  currentTargetId() {
    const item = (this.family?.loaders || []).find((l) => l.loader === this.loader);
    return item?.id || this.family?.loaders?.[0]?.id || '';
  }

  async submit() {
    if (this.creating) return;
    const name = this.nameInput.value.trim();
    const modid = this.modidInput.value.trim() || suggestModid(name);
    if (!name) {
      // 以前这里只是 focus 一下就 return —— 点了「创建」什么都没发生，人不知道卡在哪
      this.hint.textContent = '先给工程起个名字，比如「会发光的南瓜灯」。';
      this.nameInput.focus();
      return;
    }
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(modid)) {
      this.hint.textContent = 'modid 要小写字母开头，只能用小写字母、数字、下划线（2-64 位）。';
      this.modidInput.focus();
      return;
    }
    const targetId = this.currentTargetId();
    if (!targetId) { this.hint.textContent = '这个版本没有可用加载器。'; return; }

    this.creating = true;
    this.go.disabled = true;
    this.go.textContent = '正在生成工程骨架…';
    try {
      await this.onCreate({
        name,
        modid,
        packageName: this.packageInput.value.trim() || `com.example.${modid}`,
        targetId,
      });
      this.close();
    } catch (err) {
      this.hint.textContent = `创建失败：${err.message}`;
    } finally {
      this.creating = false;
      this.go.disabled = false;
      this.go.textContent = '创建并开始';
    }
  }
}

/** 中文名字没法直接当 modid：给一个稳定的英文兜底。 */
function suggestModid(name) {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (/^[a-z][a-z0-9_]{1,63}$/.test(ascii)) return ascii;
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) % 100000;
  return `mymod_${hash.toString(36).padStart(4, '0')}`;
}