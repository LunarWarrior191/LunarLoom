/**
 * 对话区渲染。
 *
 * 输入是一串事件（和主进程写进 transcript 的是同一份），输出是气泡、工具卡、
 * 进度卡、待办条。刻意做成「事件 → DOM」的单向映射：回放历史与实时收到事件
 * 走的是同一段代码，所以刷新/切换工程不会出现两种表现。
 */
import { el, clear, icon, baseName, fmtMs } from '../lib/dom.js';
import { renderMarkdown } from '../lib/markdown.js';

const TOOL_CN = {
  read: '读文件', write: '写文件', edit: '改代码', ls: '看目录', glob: '找文件', grep: '搜代码',
  delete: '删文件', mc_texture: '画贴图', mc_model: '生成模型', mc_build: '编译', mc_check: '检查',
  mc_api: '查资料', todo_write: '更新待办', update_goal: '记录目标', subagent: '派帮手',
  bash: '执行命令', web_search: '联网搜索', web_fetch: '抓网页',
};

export class ChatView {
  constructor({ onArtifact, onTodos, onGoal } = {}) {
    this.root = document.getElementById('conversation');
    this.inner = el('div', 'conversation-inner');
    this.root.appendChild(this.inner);
    this.onArtifact = onArtifact || (() => {});
    this.onTodos = onTodos || (() => {});
    this.onGoal = onGoal || (() => {});

    this.currentAI = null;      // 正在流的正文气泡
    this.aiText = '';
    this.workCard = null;
    this.toolRows = new Map();  // tool id -> 行
    this.steps = [];            // 进度卡里的步骤行
    this.busy = false;
    this.lastUserAt = 0;
  }

  reset() {
    clear(this.inner);
    this.currentAI = null;
    this.aiText = '';
    this.workCard = null;
    this.toolRows.clear();
    this.steps = [];
    this.busy = false;
  }

  atBottom() {
    const r = this.root;
    return r.scrollHeight - r.scrollTop - r.clientHeight < 120;
  }

  stick(force = false) {
    if (force || this.atBottom()) {
      this.root.scrollTop = this.root.scrollHeight;
    }
  }

  /* ------------------------------------------------------------ 历史回放 */

  replay(events) {
    this.reset();
    for (const evt of events) this.apply(evt, { replay: true });
    this.finishStreaming();
    if (this.workCard) this.workCard = null;
    this.stick(true);
  }

  /* ------------------------------------------------------------ 事件入口 */

  apply(event, { replay = false } = {}) {
    if (!event || !event.type) return;
    switch (event.type) {
      case 'user': this.renderUser(event); break;
      case 'started': this.startWork(replay); break;
      case 'thinking': this.renderThinking(event); break;
      case 'say_delta': this.streamText(event.text, replay); break;
      case 'say': this.joinStreamed(event.text); break;
      case 'tool': this.renderTool(event); break;
      case 'tool_done': this.updateTool(event); break;
      case 'todos': this.renderTodos(event.items); break;
      case 'goal': this.onGoal(event.text); break;
      case 'notice': this.renderNotice(event.text); break;
      case 'build_log': this.appendBuildLog(event.line); break;
      case 'failed': this.renderError(event.error, event.detail); break;
      case 'run_end': this.endRun(event); break;
      case 'artifact': this.onArtifact(event); break;
      case 'usage': break; // 顶栏以外不显示
      case 'progress': this.renderProgress(event); break;
      case 'history_mark': this.finishStreaming(); break;
      default: break;
    }
    if (event.type !== 'say_delta') this.stick();
  }

  /* ------------------------------------------------------------ 各类元素 */

  renderUser(event) {
    this.finishStreaming();
    const node = el('div', 'msg-user');
    if (event.steer) {
      const tag = el('span', 'steer-tag', '补充');
      node.appendChild(tag);
    }
    node.appendChild(document.createTextNode(event.text || ''));
    this.inner.appendChild(node);
    this.lastUserAt = Date.now();
  }

  startWork(replay) {
    this.busy = true;
    if (replay) return;
    this.finishStreaming();
    if (this.workCard) return;
    const card = el('div', 'work-card');
    const head = el('div', 'wc-head');
    const spin = el('i', 'wc-spin');
    const now = el('div', 'wc-now', '正在准备…');
    const clock = el('span', 'wc-clock', '0 秒');
    head.append(spin, now, clock);
    const draft = el('div', 'wc-draft');
    draft.hidden = true;
    const steps = el('div', 'wc-steps');
    card.append(head, draft, steps);
    this.inner.appendChild(card);
    this.workCard = { node: card, now, clock, draft, steps, since: Date.now(), nows: [] };
    clearInterval(this._tick);
    this._tick = setInterval(() => {
      if (!this.workCard) return;
      this.workCard.clock.textContent = fmtMs(Date.now() - this.workCard.since);
    }, 1000);
  }

  renderThinking(event) {
    if (!this.workCard) this.startWork(false);
    if (!this.workCard) return;
    this.workCard.now.textContent = event.chars > 40
      ? `正在思考 · 已想 ${Number(event.chars).toLocaleString('zh-CN')} 字`
      : '正在思考…';
  }

  /** 流式正文：一个气泡里不断追加，按 markdown 重绘。 */
  streamText(text, replay) {
    if (!text) return;
    if (!this.currentAI) {
      this.currentAI = el('div', 'msg-ai');
      this.currentAI.body = el('div', 'body');
      this.currentAI.appendChild(this.currentAI.body);
      this.inner.appendChild(this.currentAI);
      this.aiText = '';
    }
    this.aiText += text;
    this.currentAI.body.innerHTML = `${renderMarkdown(this.aiText)}<span class="cursor"></span>`;
    if (this.workCard) this.workCard.now.textContent = '正在说明…';
    if (!replay) this.stick();
  }

  /** 一段正文结束（say 事件）：去掉光标，收尾。 */
  joinStreamed(text) {
    if (!this.currentAI && text) {
      const node = el('div', 'msg-ai');
      const body = el('div', 'body');
      body.innerHTML = renderMarkdown(text);
      node.appendChild(body);
      this.inner.appendChild(node);
      return;
    }
    if (!this.currentAI) return;
    // 以「最终正文」为准：say 事件带的是完整文本，流式增量只是预览。
    // 以前这里优先用增量拼出来的 aiText，一旦两者不一致（接口改写、断流重连、
    // 回放后再接新的一轮），屏幕上就会留下半截话。谁长用谁，再兜个底。
    const finalText = text && text.length >= (this.aiText || '').length ? text : (this.aiText || text || '');
    this.currentAI.body.innerHTML = renderMarkdown(finalText);
    this.currentAI = null;
    this.aiText = '';
  }

  finishStreaming() {
    if (this.currentAI) {
      this.currentAI.body.innerHTML = renderMarkdown(this.aiText);
      this.currentAI = null;
      this.aiText = '';
    }
  }

  renderTool(event) {
    const row = el('div', 'tool-row running');
    const ico = el('span', 'ico', icon(event.name));
    const name = el('span', 'name', TOOL_CN[event.name] || event.name);
    const brief = el('span', 'brief', event.brief || '');
    if (event.brief) brief.title = event.brief;
    const status = el('span', 'status', '…');
    const head = el('summary');
    head.append(ico, name);
    if (event.brief) head.appendChild(brief);
    head.appendChild(status);
    const detail = el('div', 'detail');
    detail.hidden = true;
    const box = el('details');
    box.append(head, detail);
    row.appendChild(box);
    this.inner.appendChild(row);
    this.toolRows.set(event.id, { row, status, detail, box, started: event.at || Date.now() });
    if (this.workCard) {
      const label = `${TOOL_CN[event.name] || event.name}${event.brief ? ` ${baseName(event.brief)}` : ''}`;
      this.workCard.now.textContent = `正在${label}`;
      this.pushStep(label);
    }
  }

  pushStep(label) {
    if (!this.workCard) return;
    const node = el('div', 'wc-step now', `▸ ${label}`);
    this.workCard.steps.appendChild(node);
    // 只留最近 4 条，多了页面会被过程信息淹掉
    while (this.workCard.steps.children.length > 4) this.workCard.steps.firstChild.remove();
    this.workCard.lastStep = node;
  }

  updateTool(event) {
    const entry = this.toolRows.get(event.id);
    if (!entry) return;
    entry.row.classList.remove('running');
    entry.row.classList.add(event.ok ? 'ok' : 'err');
    entry.status.textContent = event.ok ? '✓' : '✗';
    entry.status.title = event.summary || '';
    if (event.summary) {
      entry.detail.textContent = event.summary;
      entry.detail.hidden = false;
    }
    if (this.workCard?.lastStep) {
      this.workCard.lastStep.className = `wc-step ${event.ok ? 'done' : 'done'}`;
      this.workCard.lastStep.textContent = `${event.ok ? '✓' : '✗'} ${this.workCard.lastStep.textContent.replace(/^▸ /, '')}`;
      this.workCard.lastStep = null;
    }
  }

  renderTodos(items) {
    this.onTodos(items);
  }

  renderNotice(text) {
    const row = el('div', 'notice-row', text);
    this.inner.appendChild(row);
    if (this.workCard) this.workCard.now.textContent = text;
  }

  appendBuildLog(line) {
    if (!this.buildLogNode) {
      const wrap = el('div', 'msg-ai');
      this.buildLogNode = el('div', 'build-log');
      wrap.appendChild(this.buildLogNode);
      this.inner.appendChild(wrap);
    }
    this.buildLogNode.textContent += `${line}\n`;
    this.buildLogNode.scrollTop = this.buildLogNode.scrollHeight;
  }

  renderProgress(event) {
    if (event.phase === 'download' && this.workCard) {
      const pct = event.total ? Math.round((event.got / event.total) * 100) : null;
      this.workCard.now.textContent = pct !== null
        ? `正在下载组件 ${pct}%（${(event.got / 1048576).toFixed(0)} MB）`
        : `正在下载组件（${(event.got / 1048576).toFixed(0)} MB）`;
    }
  }

  renderError(message, detail) {
    this.finishStreaming();
    const row = el('div', 'error-row');
    row.appendChild(el('b', null, '这一轮没能完成'));
    row.appendChild(document.createTextNode(String(message || '未知错误')));
    this.inner.appendChild(row);
    if (detail) {
      const box = el('details');
      box.appendChild(el('summary', null, '细节'));
      box.appendChild(el('div', 'detail', String(detail).slice(0, 4000)));
      row.appendChild(box);
    }
    this.clearWork();
  }

  endRun(event) {
    const how = event.how || 'done';
    const label = how === 'done' ? '完成' : how === 'stopped' ? '已停止' : how === 'max_steps' ? '到这轮步数上限了' : '中断';
    const row = el('div', `run-end ${how}`);
    row.append(el('span', 'dot'), el('span', null, `${label} · 用时 ${fmtMs(event.ms || 0)}`));
    this.inner.appendChild(row);
    this.clearWork();
    this.busy = false;
    this.buildLogNode = null;
  }

  clearWork() {
    clearInterval(this._tick);
    if (this.workCard) {
      this.workCard.node.remove();
      this.workCard = null;
    }
    this.busy = false;
  }
}
