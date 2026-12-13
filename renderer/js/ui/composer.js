/**
 * 输入栏 + 待办经验条。
 *
 * 交互对齐网站上的那套：Enter 发送、Shift+Enter 换行；「AI 构建」开关决定是
 * 先把想法拆成创意还是直接开工；运行中再说话就变成插话（steer）。
 */
import { el, clear, autoGrow } from '../lib/dom.js';

export class Composer {
  constructor({
    onSend, onSteer, onStop, onAttach, onTogglePlan, onPickModel, onManageModels,
  }) {
    this.onSend = onSend;
    this.onSteer = onSteer;
    this.onStop = onStop;
    this.onAttach = onAttach;
    this.onTogglePlan = onTogglePlan;
    this.onPickModel = onPickModel;
    this.onManageModels = onManageModels;

    this.form = document.getElementById('composer');
    this.input = document.getElementById('input');
    this.sendBtn = document.getElementById('sendButton');
    this.attachBtn = document.getElementById('attachButton');
    this.planSwitch = document.getElementById('planSwitch');
    this.planHint = document.getElementById('planHint');
    this.modelTrigger = document.getElementById('modelTrigger');
    this.modelLabel = document.getElementById('modelLabel');
    this.modelMenu = document.getElementById('modelMenu');
    this.ctxMeter = document.getElementById('ctxMeter');
    this.ctxText = document.getElementById('ctxText');
    this.ctxFill = document.getElementById('ctxFill');
    this.stopBtn = document.getElementById('stopButton');
    this.xpBar = document.getElementById('runBar');
    this.xpTrack = document.getElementById('runTrack');
    this.xpStep = document.getElementById('runStep');
    this.xpLevel = document.getElementById('runLevel');
    this.xpFill = document.getElementById('runFill');
    this.xpList = document.getElementById('runList');
    this.fileChips = document.getElementById('fileChips');

    this.busy = false;
    this.planMode = false;
    this.files = [];

    this.bind();
  }

  bind() {
    autoGrow(this.input);
    this.input.addEventListener('input', () => autoGrow(this.input));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.attachBtn.addEventListener('click', () => this.onAttach?.(this.files));
    this.planSwitch.addEventListener('change', () => {
      this.planMode = this.planSwitch.checked;
      this.planHint.textContent = this.planMode ? '开启 · 先拆创意再开工' : '关闭 · 原话直接制作';
      this.onTogglePlan?.(this.planMode);
    });
    this.modelTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      this.modelMenu.hidden = !this.modelMenu.hidden;
    });
    document.addEventListener('click', () => { this.modelMenu.hidden = true; });
    this.modelMenu.addEventListener('click', (e) => e.stopPropagation());
    this.stopBtn.addEventListener('click', () => this.onStop?.());
    this.xpTrack.addEventListener('click', () => {
      this.xpList.hidden = !this.xpList.hidden;
    });
  }

  submit() {
    const text = this.input.value.trim();
    if (!text) return;
    if (this.busy) {
      // 运行中：插话
      this.onSteer?.(text);
      this.input.value = '';
      autoGrow(this.input);
      return;
    }
    this.input.value = '';
    autoGrow(this.input);
    this.onSend?.(text, { plan: this.planMode });
  }

  setBusy(busy, label = '') {
    this.busy = busy;
    this.stopBtn.hidden = !busy;
    this.sendBtn.disabled = false;
    this.input.placeholder = busy
      ? '正在制作中…想改哪里可以直接说（会插进当前这一轮）'
      : '例如：做一个会发光的魔法南瓜灯，右键朝面前发射火球，冷却 3 秒';
    const state = document.getElementById('runState');
    if (state) {
      state.textContent = busy ? (label || '制作中') : '空闲';
      state.className = `run-state${busy ? ' busy' : ''}`;
    }
  }

  setRunState(text, kind = '') {
    const state = document.getElementById('runState');
    if (!state) return;
    state.textContent = text;
    state.className = `run-state ${kind}`.trim();
  }

  /** 待办 → 经验条 */
  setTodos(items) {
    this.todos = items || [];
    const total = this.todos.length;
    const done = this.todos.filter((t) => t.done).length;
    if (!total) {
      this.xpBar.hidden = true;
      return;
    }
    this.xpBar.hidden = false;
    this.xpLevel.textContent = `${done}/${total}`;
    this.xpFill.style.width = `${Math.round((done / total) * 100)}%`;
    const current = this.todos.find((t) => !t.done);
    this.xpStep.textContent = current ? `当前：${current.text}` : '全部完成';
    clear(this.xpList);
    for (const item of this.todos) {
      const row = el('div', `xp-item${item.done ? ' done' : ''}`);
      row.append(el('span', 'box'), el('span', 'txt', item.text));
      this.xpList.appendChild(row);
    }
  }

  setContext(ratio) {
    const pct = Math.round((ratio || 0) * 100);
    this.ctxText.textContent = `上下文 ${pct}%`;
    this.ctxFill.style.width = `${Math.min(100, pct)}%`;
    this.ctxMeter.className = `ctx${pct > 75 ? ' high' : pct > 50 ? ' warn' : ''}`;
  }

  setModelLabel(text) {
    this.modelLabel.textContent = text;
  }

  setModelList(profiles, activeId) {
    clear(this.modelMenu);
    for (const p of profiles) {
      const btn = el('button', `model-opt${p.id === activeId ? ' on' : ''}`);
      btn.type = 'button';
      btn.append(el('b', null, p.name || p.id));
      btn.append(el('small', null, `${p.model || '未填模型'} · ${p.kind}`));
      btn.addEventListener('click', () => {
        this.modelMenu.hidden = true;
        this.onPickModel?.(p.id);
      });
      this.modelMenu.appendChild(btn);
    }
    const sep = el('div', 'sep');
    this.modelMenu.appendChild(sep);
    const manage = el('button', 'manage', '管理模型配置…');
    manage.type = 'button';
    manage.addEventListener('click', () => {
      this.modelMenu.hidden = true;
      this.onManageModels?.();
    });
    this.modelMenu.appendChild(manage);
  }

  setFiles(files) {
    this.files = files || [];
    clear(this.fileChips);
    this.fileChips.hidden = !this.files.length;
    for (const f of this.files) {
      const chip = el('div', 'file-chip');
      chip.append(el('span', null, `📎 ${f.name}`));
      const x = el('button', null, '✕');
      x.type = 'button';
      x.addEventListener('click', () => {
        this.setFiles(this.files.filter((x2) => x2 !== f));
      });
      chip.appendChild(x);
      this.fileChips.appendChild(chip);
    }
  }

  focus() {
    this.input.focus();
  }

  /** 把一句话塞进输入框并保持焦点（起始提示词用）。 */
  draft(text) {
    this.input.value = text;
    autoGrow(this.input);
    this.input.focus();
  }
}