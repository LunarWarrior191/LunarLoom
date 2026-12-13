'use strict';
/**
 * 内核：把「一句话」跑成「一个能编译的模组」的那个循环。
 *
 * 结构上照着网站上那套事件模型来（user / thinking / say_delta / tool / tool_done /
 * todos / usage / notice / failed / run_end），因为渲染层就是照着这些事件画的。
 *
 * 一轮 run() 做的事：
 *   1. 拼系统提示（含当前工程状态与待办）
 *   2. 调模型，边流边把正文和推理推给界面
 *   3. 拿到工具调用 → 执行 → 结果回填 → 再调模型
 *   4. 直到模型不再调工具、或步数用完、或用户按了停止
 *
 * 上下文管理：超过窗口 75% 就把前半段对话压成一份工程笔记（真的再调一次模型去压），
 * 这样长对话不会一下子撞墙。
 */
const llm = require('../llm/client');
const tokens = require('../llm/tokens');
const prompts = require('./prompts');
const tools = require('../tools');
const log = require('../core/logger');

const MAX_TOOL_RESULT = 24000;
const PARALLEL_SAFE = new Set(['read', 'ls', 'grep', 'glob', 'mc_api']);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  });
}

/** 工具调用的「人话摘要」，界面上那行小字用它。 */
function briefOf(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (args.path) return String(args.path);
  if (args.pattern) return String(args.pattern);
  if (args.query) return String(args.query);
  if (args.url) return String(args.url);
  if (args.command) return String(args.command).slice(0, 80);
  if (args.items) return `${args.items.length} 项待办`;
  if (args.task) return String(args.task).slice(0, 60);
  if (args.prompt) return String(args.prompt).slice(0, 60);
  if (args.goal) return String(args.goal).slice(0, 60);
  return '';
}

function shapeArgs(name, args) {
  if (!args || typeof args !== 'object') return {};
  return args;
}

/** 友好化接口错误：用户看得懂的那种。 */
function friendlyError(err) {
  const status = err.status || 0;
  const raw = String(err.message || '');
  if (status === 401 || status === 403) return `API Key 不对或没有权限（${status}）。去「设置 → 模型」检查一下 key 和地址。`;
  if (status === 402) return '这个 API 账户余额不足（402）。换个 key 或充值后再试。';
  if (status === 404) return `接口地址或模型名不对（404）。检查 baseURL 是否要到 /v1，以及模型名是否拼对。`;
  if (status === 429) return '接口限流了（429），等一下再试，或者换个模型配置。';
  if (status >= 500) return `模型服务端出错（${status}），通常等一会儿就好。`;
  if (/ENOTFOUND|EAI_AGAIN|fetch failed|ECONNREFUSED/i.test(raw)) return `连不上模型接口。检查网络、baseURL，或代理设置。\n(${raw.slice(0, 120)})`;
  if (err.code === 'no_key') return raw;
  return raw || '模型调用失败';
}

class Kernel {
  /**
   * @param {object} opts
   * @param {object} opts.project     工程对象 {id, name, meta, target, ...}
   * @param {object} opts.config      配置快照
   * @param {function} opts.emit      事件出口
   * @param {string} opts.workspace   工程目录
   */
  constructor({ project, config, emit, workspace, depth = 0, parentEmit = null }) {
    this.project = project;
    this.config = config;
    this.emitRaw = emit || (() => {});
    this.workspace = workspace;
    this.depth = depth;
    this.parentEmit = parentEmit;
    this.messages = [];
    this.todos = [];
    this.goal = '';
    this.lastBuild = null;
    this.running = false;
    this.stopRequested = false;
    this.abort = new AbortController();
    this.steerQueue = [];
    this.usage = { input: 0, output: 0 };
    this.subagentCount = 0;
    /** 还活着的帮手。主人喊停的时候它们也得停，否则后台还在写文件、还在编译。 */
    this.children = new Set();
  }

  emit(event) {
    try {
      this.emitRaw(event);
    } catch (err) {
      log.warn('事件处理出错：', err.message);
    }
  }

  setTodos(items) {
    this.todos = items;
    this.emit({ type: 'todos', items });
  }

  setGoal(text) {
    this.goal = text;
    this.emit({ type: 'goal', text });
  }

  toolContext(toolNames) {
    const allowed = registryFor(this.config, { depth: this.depth, tools: toolNames });
    return {
      workspace: this.workspace,
      project: { ...this.project, meta: { ...(this.project.meta || {}) } },
      config: this.config,
      signal: this.abort.signal,
      emit: (e) => this.emit(e),
      setTodos: (items) => this.setTodos(items),
      setGoal: (text) => this.setGoal(text),
      runSubagent: (opts) => this.spawnSubagent({ task: opts.task, tools: opts.tools || this.allowedToolNames }),
      allowedTools: this.allowedToolNames || allowed,
    };
  }

  /** 当前上下文的估算用量（0-1）。 */
  contextRatio() {
    const profile = llmProfile(this.config);
    const used = tokens.estimateMessages(this.systemMessages()) + tokens.estimateMessages(this.messages);
    return used / Math.max(1, profile.contextWindow || 128000);
  }

  systemMessages() {
    const ctx = {
      project: { ...this.project, files: this.project.files || [], meta: this.project.meta || {} },
      todos: this.todos,
      lastBuild: this.lastBuild,
    };
    return [{ role: 'system', content: prompts.systemPrompt(ctx) }];
  }

  /**
   * 跑一轮。
   * @param {string} userText
   * @param {object} [opts]
   * @param {boolean} [opts.quiet] 不向界面推 say_delta（子代理用）
   */
  async run(userText, { quiet = false } = {}) {
    if (this.running) throw new Error('这一轮还在跑');
    this.running = true;
    this.stopRequested = false;
    this.abort = new AbortController();
    const startedAt = Date.now();
    const profile = llmProfile(this.config);

    this.messages.push({ role: 'user', content: userText });
    this.emit({ type: 'user', text: userText });
    this.emit({ type: 'started', at: Date.now() });

    let finalText = '';
    let how = 'done';
    try {
      const list = tools.registry({
        config: this.config,
        allowShell: this.depth === 0,
        allowSubagent: this.depth === 0,
      });
      const schemas = profile.toolMode === 'prompt' ? null : tools.schemas(list);
      const maxSteps = this.config.kernel?.maxSteps || 120;

      for (let step = 0; step < maxSteps; step += 1) {
        if (this.stopRequested) { how = 'stopped'; break; }
        await this.maybeCompact();
        this.drainSteer();

        const stepResult = await this.callModel({ profile, schemas, quiet });

        if (stepResult.text) {
          finalText = finalText ? `${finalText}\n\n${stepResult.text}` : stepResult.text;
        }

        if (!stepResult.toolCalls.length) {
          how = 'done';
          break;
        }

        this.messages.push({
          role: 'assistant',
          content: stepResult.text || '',
          toolCalls: stepResult.toolCalls,
        });

        const results = await this.runTools(stepResult.toolCalls, quiet);
        for (const r of results) {
          this.messages.push({
            role: 'tool',
            toolCallId: r.id,
            name: r.name,
            content: r.content.slice(0, MAX_TOOL_RESULT),
          });
        }
        // 最后一步没有工具调用时会在下一圈退出；这里兜一下步数用尽
        if (step === maxSteps - 1) how = 'max_steps';
      }
    } catch (err) {
      if (err.name === 'AbortError' || this.stopRequested) {
        how = 'stopped';
      } else {
        how = 'failed';
        const message = friendlyError(err);
        log.error('这一轮失败：', err.message);
        this.emit({ type: 'failed', error: message, detail: String(err.raw || err.stack || '').slice(0, 2000) });
        finalText = finalText || '';
      }
    } finally {
      this.running = false;
    }

    this.emit({
      type: 'run_end',
      how,
      ms: Date.now() - startedAt,
      usage: this.usage,
    });
    return { how, text: finalText, usage: this.usage };
  }

  /** 用户在一轮进行中插话：下一圈 LLM 调用之前带进去。 */
  steer(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    this.steerQueue.push(t);
    return true;
  }

  drainSteer() {
    while (this.steerQueue.length) {
      const text = this.steerQueue.shift();
      this.messages.push({ role: 'user', content: `（用户在制作过程中补充说）${text}` });
      this.emit({ type: 'user', text, steer: true });
    }
  }

  stop() {
    this.stopRequested = true;
    try { this.abort.abort(); } catch { /* ignore */ }
    // 派出去的帮手各有一个自己的 AbortController，光停自己是不够的：
    // 用户点了「停止」，后台还在写文件、还在跑 gradle，那就等于没停。
    for (const child of this.children) {
      try { child.stop(); } catch { /* ignore */ }
    }
    this.children.clear();
  }

  /* ------------------------------------------------------------ 模型调用 */

  async callModel({ profile, schemas, quiet }) {
    const history = this.composeHistory();
    const attemptLimit = (this.config.kernel?.retryLimit || 2) + 1;
    let text = '';
    const toolCalls = [];

    for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
      text = '';
      toolCalls.length = 0;
      let reasoningChars = 0;
      let sayBuffer = '';
      let flushTimer = null;
      const flush = () => {
        if (!sayBuffer) return;
        if (!quiet) this.emit({ type: 'say_delta', text: sayBuffer });
        sayBuffer = '';
      };
      try {
        for await (const evt of llm.chatStream({
          profile,
          messages: [...this.systemMessages(), ...history],
          tools: schemas,
          signal: this.abort.signal,
        })) {
          if (evt.type === 'text') {
            text += evt.text;
            if (!quiet) {
              sayBuffer += evt.text;
              if (sayBuffer.length > 60) flush();
              else if (!flushTimer) {
                flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 120);
              }
            }
          } else if (evt.type === 'reasoning') {
            reasoningChars += evt.text.length;
            if (!quiet && this.config.kernel?.showThinking) {
              this.emit({ type: 'thinking', chars: reasoningChars });
            }
          } else if (evt.type === 'tool_call') {
            toolCalls.push(evt);
          } else if (evt.type === 'usage') {
            this.usage.input += evt.input;
            this.usage.output += evt.output;
            this.emit({ type: 'usage', input: this.usage.input, output: this.usage.output, ctx: this.contextRatio() });
          }
        }
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        flush();
        break;
      } catch (err) {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        if (err.name === 'AbortError' || this.stopRequested) throw err;
        const retryable = err.retryable || /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(err.message || '');
        if (attempt < attemptLimit && retryable) {
          const wait = 1200 * attempt;
          this.emit({ type: 'notice', text: `模型接口抖动，${(wait / 1000).toFixed(1)} 秒后重试（第 ${attempt} 次）` });
          await sleep(wait, this.abort.signal);
          continue;
        }
        throw err;
      }
    }

    // 提示词协议的退路：模型不会调工具时，让它把调用写成 ```tool {...}``` 块
    let calls = toolCalls;
    let finalText = text;
    if (profile.toolMode === 'prompt') {
      const parsed = parsePromptTools(text);
      if (parsed.calls.length) {
        calls = parsed.calls;
        finalText = parsed.clean;
      }
    }

    // 正文在「剥掉工具块之后」才作为一次 say 落定，界面上不会残留协议文本
    if (!quiet && finalText.trim()) this.emit({ type: 'say', text: finalText });

    return {
      text: finalText,
      toolCalls: calls.map((c) => ({
        id: c.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        name: c.name,
        arguments: shapeArgs(c.name, c.arguments),
      })),
    };
  }

  /* ------------------------------------------------------------ 工具执行 */

  async runTools(calls, quiet) {
    const results = new Array(calls.length);
    const ctx = this.toolContext();
    const allowed = new Set(ctx.allowedTools);

    const runOne = async (call, index) => {
      const startedAt = Date.now();
      const brief = briefOf(call.name, call.arguments);
      if (!quiet) {
        this.emit({ type: 'tool', id: call.id, name: call.name, brief, path: call.arguments?.path, args: call.arguments, at: startedAt });
      }
      if (!allowed.has(call.name)) {
        // 分清两件事：工具根本不存在（名字打错了），还是存在但这一层不给用
        // （子代理里没有 bash）。前者要给出候选名，否则模型会拿同一个错名字反复试。
        const exists = tools.has(call.name);
        let content = `工具 ${call.name} 在这一层不可用（比如派出去的帮手不能用 bash）。换个做法，或者让主对话来做。`;
        if (!exists) {
          const near = tools.suggest(call.name);
          content = `没有叫 ${call.name} 的工具。${near.length ? `你是不是想用：${near.join(' / ')}` : '可用的工具在系统提示词里列着。'}`;
        }
        results[index] = { id: call.id, name: call.name, content, ok: false };
        this.emit({ type: 'tool_done', id: call.id, name: call.name, ok: false, summary: exists ? '这一层不可用' : '没有这个工具', ms: 0 });
        return;
      }
      const out = await tools.execute(call.name, call.arguments, ctx);
      results[index] = { id: call.id, name: call.name, content: out.content, ok: out.ok };
      if (out.meta?.kind === 'jar' || out.meta?.kind === 'zip') {
        this.emit({ type: 'artifact', kind: out.meta.kind, path: out.meta.artifact });
      }
      if (out.meta?.kind === 'texture') this.emit({ type: 'artifact', kind: 'texture', path: out.meta.path });
      if (call.name === 'mc_build') {
        this.lastBuild = { ok: out.ok, summary: out.ok ? '通过' : '失败', at: Date.now(), errors: out.meta?.errors || [] };
      }
      if (!quiet) {
        this.emit({
          type: 'tool_done',
          id: call.id,
          name: call.name,
          ok: out.ok,
          ms: Date.now() - startedAt,
          summary: summarize(out.content),
          path: call.arguments?.path,
        });
      }
    };

    // 只读的几个可以一起跑；写文件、编译这类必须按顺序，否则容易互相踩
    const safe = calls.every((c) => PARALLEL_SAFE.has(c.name));
    if (safe && calls.length > 1) {
      await Promise.all(calls.map((c, i) => runOne(c, i)));
    } else {
      for (let i = 0; i < calls.length; i += 1) {
        if (this.stopRequested) {
          results[i] = { id: calls[i].id, name: calls[i].name, content: '用户停止了这一轮，这个工具没有执行。', ok: false };
          continue;
        }
        await runOne(calls[i], i);
      }
    }
    return results.filter(Boolean);
  }

  /* ------------------------------------------------------------ 上下文压缩 */

  composeHistory() {
    // 系统提示单独传，历史里去掉
    return this.messages.filter((m) => m.role !== 'system');
  }

  async maybeCompact() {
    const profile = llmProfile(this.config);
    const ratio = this.contextRatio();
    if (ratio < 0.75) return;
    const keep = 6;
    if (this.messages.length <= keep + 2) return;
    const old = this.messages.slice(0, this.messages.length - keep);
    const recent = this.messages.slice(-keep);
    this.emit({ type: 'notice', text: '上下文快满了，正在把前面的对话压缩成工程笔记…' });
    try {
      let digest = '';
      for await (const evt of llm.chatStream({
        profile: { ...profile, maxTokens: Math.min(2000, profile.maxTokens) },
        messages: [
          { role: 'system', content: prompts.compactPrompt() },
          { role: 'user', content: old.map((m) => `${m.role}: ${String(m.content || '').slice(0, 4000)}`).join('\n---\n').slice(0, 60000) },
        ],
        tools: null,
        signal: this.abort.signal,
      })) {
        if (evt.type === 'text') digest += evt.text;
      }
      if (digest.trim()) {
        this.messages = [
          { role: 'user', content: `（这是之前对话的工程笔记，供你继续）\n${digest.trim()}` },
          { role: 'assistant', content: '收到，我按这份笔记继续。' },
          ...recent,
        ];
        this.emit({ type: 'notice', text: '压缩完成，继续干活。' });
      }
    } catch (err) {
      log.warn('压缩失败，改成硬截断：', err.message);
      this.messages = [...this.messages.slice(0, 1), ...recent];
    }
  }

  /* ------------------------------------------------------------ 子代理 */

  async spawnSubagent({ task, tools: allowed }) {
    if (this.depth > 0) throw new Error('帮手不能再派帮手');
    const max = this.config.kernel?.subagentMax || 3;
    if (this.subagentCount >= max) throw new Error(`这一轮最多派 ${max} 个帮手`);
    this.subagentCount += 1;
    this.emit({ type: 'sub_started', task: task.slice(0, 120) });
    const child = new Kernel({
      project: this.project,
      config: this.config,
      emit: (e) => {
        if (e.type === 'say_delta' || e.type === 'say') return;
        this.emit({ ...e, agent: `sub${this.subagentCount}` });
      },
      workspace: this.workspace,
      depth: this.depth + 1,
    });
    child.allowedToolNames = allowed;
    this.children.add(child);
    try {
      const result = await child.run(task, { quiet: true });
      this.emit({ type: 'sub_done', task: task.slice(0, 120) });
      return { ok: result.how === 'done', content: result.text || '（没有返回）' };
    } catch (err) {
      this.emit({ type: 'sub_done', task: task.slice(0, 120), ok: false });
      return { ok: false, content: `帮手出错：${err.message}` };
    } finally {
      this.children.delete(child);
    }
  }

  /* ------------------------------------------------------------ 规划模式 */

  async plan(userText) {
    const profile = llmProfile(this.config);
    let raw = '';
    for await (const evt of llm.chatStream({
      profile: { ...profile, maxTokens: Math.min(4000, profile.maxTokens) },
      messages: [{ role: 'user', content: prompts.planPrompt(userText) }],
      tools: null,
      signal: AbortSignal.timeout(180000),
    })) {
      if (evt.type === 'text') raw += evt.text;
    }
    const jsonText = raw.replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim();
    const start = jsonText.indexOf('{');
    const end = jsonText.lastIndexOf('}');
    if (start < 0 || end < 0) throw new Error('模型没有返回可用的方案');
    const data = JSON.parse(jsonText.slice(start, end + 1));
    return {
      title: data.title || userText.slice(0, 30),
      ideas: Array.isArray(data.ideas) ? data.ideas.slice(0, 6) : [],
      build: data.build || '',
    };
  }
}

function registryFor(config, { depth, tools: only } = {}) {
  const all = tools.registry({ config, allowShell: depth === 0, allowSubagent: depth === 0 });
  const names = all.map((t) => t.name);
  if (!only || !only.length) return names;
  return names.filter((n) => only.includes(n));
}

function llmProfile(config) {
  const profiles = config.llm?.profiles || [];
  return profiles.find((p) => p.id === config.llm?.activeProfileId) || profiles[0] || {};
}

function summarize(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 100 ? `${clean.slice(0, 100)}…` : clean;
}

/** 从模型正文里抠出 ```tool {...}``` 块（提示词协议）。 */
function parsePromptTools(text) {
  const calls = [];
  const re = /```(?:tool|tool_call|json)?\s*(\{[\s\S]*?\})\s*```/g;
  let match;
  let clean = text;
  while ((match = re.exec(text))) {
    try {
      const data = JSON.parse(match[1]);
      const name = data.name || data.tool;
      if (!name || !tools.has(name)) continue;
      calls.push({ id: data.id, name, arguments: data.arguments || data.args || data.params || {} });
      clean = clean.replace(match[0], '');
    } catch { /* 不是工具块 */ }
  }
  return { calls, clean: clean.trim() };
}

module.exports = { Kernel, friendlyError, briefOf, parsePromptTools, llmProfile };