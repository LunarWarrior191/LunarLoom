/**
 * AI 构建弹层：先把一句话拆成几条创意，挑中的才进这一轮。
 *
 * 和网站上那套一致：不给用户看「思考」，只给可选项 + 一句最小可用版本的建议。
 */
import { el, clear } from '../lib/dom.js';
import { toast } from '../api.js';

export class PlanModal {
  constructor({ onConfirm } = {}) {
    this.modal = document.getElementById('planModal');
    this.body = document.getElementById('planBody');
    this.hint = document.getElementById('planHintText');
    this.go = document.getElementById('planGo');
    this.onConfirm = onConfirm || (() => {});
    this.plan = null;
    this.picked = new Set();
    this.text = '';

    for (const closer of this.modal.querySelectorAll('[data-close]')) {
      closer.addEventListener('click', () => this.close());
    }
    this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.close(); });
    this.go.addEventListener('click', () => this.confirm());
  }

  close() { this.modal.hidden = true; }

  async open(text, projectId) {
    this.modal.hidden = false;
    this.text = text;
    this.plan = null;
    this.picked.clear();
    clear(this.body);
    const loading = el('div', 'plan-loading');
    const spin = el('i', 'wc-spin');
    loading.append(spin, el('span', null, '正在把你这句话拆成可执行的创意…'));
    this.body.appendChild(loading);
    this.hint.textContent = '';
    this.go.disabled = true;
    this.go.textContent = '生成中就绪可点';

    try {
      const res = await window.api.kernel.plan({ projectId, text });
      if (!res.ok) throw new Error(res.error);
      this.plan = res.data;
      this.render();
    } catch (err) {
      clear(this.body);
      this.body.appendChild(el('p', 'error-row', `拆解失败：${err.message}`));
      this.hint.textContent = '也可以关掉「AI 构建」，直接让 AI 按原话做。';
    }
  }

  render() {
    const plan = this.plan;
    clear(this.body);
    const head = el('div', 'plan-summary');
    head.textContent = plan.title || this.text;
    this.body.appendChild(head);

    // 默认全选：用户没说不要，就都做
    (plan.ideas || []).forEach((idea, i) => this.picked.add(i));
    for (const [i, idea] of (plan.ideas || []).entries()) {
      const node = el('div', 'plan-idea on');
      node.append(el('span', 'tick'));
      const info = el('div');
      info.append(el('b', null, idea.name || `创意 ${i + 1}`));
      info.append(el('p', null, idea.summary || ''));
      node.appendChild(info);
      node.addEventListener('click', () => {
        if (this.picked.has(i)) { this.picked.delete(i); node.classList.remove('on'); }
        else { this.picked.add(i); node.classList.add('on'); }
        this.updateHint();
      });
      this.body.appendChild(node);
    }
    if (plan.build) {
      const note = el('p', 'hint', `建议先做：${plan.build}`);
      this.body.appendChild(note);
    }
    this.go.disabled = false;
    this.go.textContent = '按这些开工';
    this.updateHint();
  }

  updateHint() {
    this.hint.textContent = this.picked.size
      ? `已选 ${this.picked.size}/${(this.plan.ideas || []).length} 条创意`
      : '一条都没选：AI 只会按你原话来';
  }

  confirm() {
    const chosen = [...this.picked].map((i) => this.plan.ideas[i]).filter(Boolean);
    const parts = [this.text];
    if (chosen.length) {
      parts.push('', '想做的创意：');
      for (const idea of chosen) parts.push(`- ${idea.name}：${idea.summary}`);
    }
    if (this.plan?.build) parts.push('', `先做最小可用版本：${this.plan.build}`);
    this.close();
    this.onConfirm(parts.join('\n'));
  }
}