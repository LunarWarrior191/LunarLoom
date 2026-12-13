'use strict';
/**
 * 模型接入层。
 *
 * 支持的接口格式：
 *   openai    —— /chat/completions（OpenAI、DeepSeek、Kimi、Qwen、Together、ollama、
 *                one-api/new-api 这类中转，全部走这一套）
 *   anthropic —— /v1/messages
 *   gemini    —— /v1beta/models/<model>:streamGenerateContent
 *   custom    —— 和 openai 一样，只是允许完全自定义 header / 路径（自建网关）
 *
 * 对外只有一个 async generator：chatStream(...) yield 统一事件，
 *   {type:'text', text}        正文增量
 *   {type:'reasoning', text}   推理增量（DeepSeek-R1 / o 系列那种）
 *   {type:'tool_call', id, name, arguments}  一次完整的工具调用（流结束后才发）
 *   {type:'usage', input, output}
 *   {type:'finish', reason}
 * 上层（kernel/agent）不关心是哪家接口。
 */
const log = require('../core/logger');

class LlmError extends Error {
  constructor(message, { status = 0, code = '', retryable = false, raw = '' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.raw = raw;
  }
}

function joinURL(base, suffix) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) return suffix;
  // 用户可能把完整路径填进 baseURL 了，这里只补缺的那一段
  if (b.endsWith(suffix)) return b;
  return b + suffix;
}

function headersFor(profile) {
  const h = { 'content-type': 'application/json', accept: 'text/event-stream' };
  const extra = profile.headers || {};
  for (const [k, v] of Object.entries(extra)) if (k && v !== undefined && v !== null) h[k] = String(v);
  return h;
}

/** 把各家 SSE 的 data: 行读成对象流。 */
async function* sseLines(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          yield JSON.parse(data);
        } catch {
          /* 半截 JSON / 心跳，跳过 */
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/** 有些中转不吐 SSE，直接回一整个 JSON —— 认出来当单条事件用。 */
async function readWhole(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new LlmError(`接口返回了无法解析的内容：${text.slice(0, 300)}`, { status: response.status, raw: text });
  }
}

async function ensureOk(response) {
  if (response.ok) return;
  let detail = '';
  try {
    const text = await response.text();
    detail = text.slice(0, 800);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || j.error || detail;
    } catch { /* 原文 */ }
  } catch { /* ignore */ }
  const status = response.status;
  throw new LlmError(`${status} ${typeof detail === 'string' ? detail.slice(0, 600) : ''}`.trim(), {
    status,
    retryable: status === 429 || status >= 500,
  });
}

/* ------------------------------------------------------------------ 提示词消息转换 */

/**
 * 内部统一消息格式（贴近 OpenAI）：
 *   { role:'system'|'user'|'assistant'|'tool', content:string,
 *     toolCalls?:[{id,name,arguments:object}], toolCallId?, name? }
 */
function openaiMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.arguments || {}) },
        })),
      };
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content || '' };
    }
    if (m.role === 'assistant' && m.reasoning) {
      return { role: 'assistant', content: m.content || '' };
    }
    return { role: m.role, content: m.content ?? '' };
  });
}

function anthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: String(m.content ?? '') }],
      });
      continue;
    }
    if (m.role === 'assistant') {
      const content = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls || []) {
        content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments || {} });
      }
      if (content.length) out.push({ role: 'assistant', content });
      continue;
    }
    out.push({ role: 'user', content: String(m.content ?? '') });
  }
  return out;
}

function geminiContents(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      out.push({
        role: 'user',
        parts: [{ functionResponse: { name: m.name || 'tool', response: { content: String(m.content ?? '') } } }],
      });
      continue;
    }
    if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const c of m.toolCalls || []) parts.push({ functionCall: { name: c.name, args: c.arguments || {} } });
      if (parts.length) out.push({ role: 'model', parts });
      continue;
    }
    out.push({ role: 'user', parts: [{ text: String(m.content ?? '') }] });
  }
  return out;
}

function openaiTools(tools) {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters || { type: 'object', properties: {} } },
  }));
}

function anthropicTools(tools) {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters || { type: 'object', properties: {} },
  }));
}

function geminiTools(tools) {
  if (!tools?.length) return undefined;
  return [{
    functionDeclarations: tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: sanitizeGeminiSchema(t.parameters || { type: 'object', properties: {} }),
    })),
  }];
}

/** Gemini 不接受 additionalProperties / $schema 这类字段。 */
function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const out = Array.isArray(schema) ? [] : {};
  for (const [k, v] of Object.entries(schema)) {
    if (['additionalProperties', '$schema', 'title', 'default', 'examples'].includes(k)) continue;
    out[k] = v && typeof v === 'object' ? sanitizeGeminiSchema(v) : v;
  }
  if (!out.type && out.properties) out.type = 'object';
  return out;
}

function reasoningParams(profile) {
  const level = profile.reasoning || 'off';
  if (level === 'off') return {};
  // 只发 reasoning_effort：这是 OpenAI 及各家中转最通用的一种写法。
  // 各家的「思考预算」字段名都不一样，硬塞反而会被 400 拒掉。
  return { reasoning_effort: level };
}

/* ------------------------------------------------------------------ 各家对话实现 */

async function* streamOpenAI(profile, messages, tools, signal) {
  const body = {
    model: profile.model,
    messages: openaiMessages(messages),
    stream: true,
    stream_options: { include_usage: true },
    temperature: profile.temperature,
    max_tokens: profile.maxTokens,
    ...reasoningParams(profile),
  };
  const t = openaiTools(tools);
  if (t) { body.tools = t; body.tool_choice = 'auto'; }

  const url = joinURL(profile.baseURL, '/chat/completions');
  const headers = headersFor(profile);
  headers.authorization = `Bearer ${profile.apiKey}`;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!response.ok) {
    const err = await ensureOk(response).catch((e) => { throw e; });
    throw err;
  }
  const ctype = response.headers.get('content-type') || '';
  if (!ctype.includes('event-stream')) {
    // 不支持流的网关：按整包处理
    const data = await readWhole(response);
    const choice = data.choices?.[0];
    const msg = choice?.message || {};
    if (msg.reasoning_content) yield { type: 'reasoning', text: String(msg.reasoning_content) };
    if (msg.content) yield { type: 'text', text: String(msg.content) };
    for (const c of msg.tool_calls || []) {
      yield { type: 'tool_call', id: c.id || `call_${Math.random().toString(36).slice(2, 9)}`, name: c.function?.name, arguments: safeJson(c.function?.arguments) };
    }
    if (data.usage) yield { type: 'usage', input: data.usage.prompt_tokens || 0, output: data.usage.completion_tokens || 0 };
    yield { type: 'finish', reason: choice?.finish_reason || 'stop' };
    return;
  }

  const acc = new Map(); // index -> {id,name,args}
  let usage = null;
  let reason = 'stop';
  for await (const chunk of sseLines(response)) {
    if (chunk.error) throw new LlmError(chunk.error.message || '接口返回错误', { retryable: false });
    const choice = chunk.choices?.[0];
    if (chunk.usage) usage = chunk.usage;
    if (!choice) continue;
    const delta = choice.delta || {};
    const think = delta.reasoning_content || delta.reasoning;
    if (think) yield { type: 'reasoning', text: String(think) };
    if (delta.content) yield { type: 'text', text: String(delta.content) };
    for (const call of delta.tool_calls || []) {
      const idx = call.index ?? 0;
      const cur = acc.get(idx) || { id: '', name: '', args: '' };
      if (call.id) cur.id = call.id;
      if (call.function?.name) cur.name = call.function.name;
      if (call.function?.arguments) cur.args += call.function.arguments;
      acc.set(idx, cur);
    }
    if (choice.finish_reason) reason = choice.finish_reason;
  }
  for (const [idx, cur] of [...acc.entries()].sort((a, b) => a[0] - b[0])) {
    if (!cur.name) continue;
    yield {
      type: 'tool_call',
      id: cur.id || `call_${idx}_${Math.random().toString(36).slice(2, 8)}`,
      name: cur.name,
      arguments: safeJson(cur.args),
    };
  }
  if (usage) yield { type: 'usage', input: usage.prompt_tokens || 0, output: usage.completion_tokens || 0 };
  yield { type: 'finish', reason };
}

function safeJson(text) {
  if (!text) return {};
  if (typeof text === 'object') return text;
  try {
    return JSON.parse(text);
  } catch {
    // 模型偶尔漏个右括号，尽力补一刀
    try { return JSON.parse(text.replace(/,\s*$/, '') + '}'); } catch { return { _raw: String(text) }; }
  }
}

async function* streamAnthropic(profile, messages, tools, signal) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const body = {
    model: profile.model,
    system: system || undefined,
    messages: anthropicMessages(messages),
    max_tokens: profile.maxTokens,
    temperature: profile.temperature,
    stream: true,
  };
  const t = anthropicTools(tools);
  if (t) { body.tools = t; }
  if (profile.reasoning && profile.reasoning !== 'off') {
    const budget = { low: 1024, medium: 4096, high: 16384 }[profile.reasoning] || 2048;
    body.thinking = { type: 'enabled', budget_tokens: budget };
    delete body.temperature;
  }
  const headers = headersFor(profile);
  headers['x-api-key'] = profile.apiKey;
  headers['anthropic-version'] = headers['anthropic-version'] || '2023-06-01';
  headers['anthropic-beta'] = headers['anthropic-beta'] || 'prompt-caching-2024-07-31';
  const response = await fetch(joinURL(profile.baseURL, '/messages'), {
    method: 'POST', headers, body: JSON.stringify(body), signal,
  });
  if (!response.ok) { await ensureOk(response); }

  const blocks = new Map();
  let usage = null;
  let stopReason = 'stop';
  for await (const evt of sseLines(response)) {
    const type = evt.type;
    if (type === 'content_block_start') {
      blocks.set(evt.index, { ...evt.content_block, json: '' });
    } else if (type === 'content_block_delta') {
      const d = evt.delta || {};
      if (d.type === 'text_delta') yield { type: 'text', text: d.text };
      else if (d.type === 'thinking_delta') yield { type: 'reasoning', text: d.thinking };
      else if (d.type === 'input_json_delta') {
        const b = blocks.get(evt.index);
        if (b) b.json += d.partial_json || '';
      }
    } else if (type === 'content_block_stop') {
      const b = blocks.get(evt.index);
      if (b && b.type === 'tool_use') {
        yield { type: 'tool_call', id: b.id, name: b.name, arguments: safeJson(b.json) };
      }
      blocks.delete(evt.index);
    } else if (type === 'message_delta') {
      // message_delta 只带 output_tokens，input_tokens 在 message_start 里，
      // 这里必须合并而不是覆盖，否则上下文条永远显示 0。
      if (evt.usage) usage = { ...(usage || {}), ...evt.usage };
      if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
    } else if (type === 'message_start' && evt.message?.usage) {
      usage = { ...(usage || {}), input_tokens: evt.message.usage.input_tokens };
    } else if (type === 'error') {
      throw new LlmError(evt.error?.message || '接口返回错误');
    }
  }
  if (usage) yield { type: 'usage', input: usage.input_tokens || 0, output: usage.output_tokens || 0 };
  yield { type: 'finish', reason: stopReason };
}

async function* streamGemini(profile, messages, tools, signal) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const body = {
    contents: geminiContents(messages),
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    generationConfig: {
      temperature: profile.temperature,
      maxOutputTokens: profile.maxTokens,
    },
  };
  const t = geminiTools(tools);
  if (t) body.tools = t;

  const base = profile.baseURL || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base.replace(/\/+$/, '')}/models/${encodeURIComponent(profile.model)}:streamGenerateContent?alt=sse`;
  const headers = headersFor(profile);
  headers['x-goog-api-key'] = profile.apiKey;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!response.ok) { await ensureOk(response); }

  let usage = null;
  for await (const chunk of sseLines(response)) {
    if (chunk.error) throw new LlmError(chunk.error.message || '接口返回错误');
    if (chunk.usageMetadata) usage = chunk.usageMetadata;
    const parts = chunk.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.thought && part.text) yield { type: 'reasoning', text: part.text };
      else if (part.text) yield { type: 'text', text: part.text };
      else if (part.functionCall) {
        yield {
          type: 'tool_call',
          id: part.functionCall.id || `call_${Math.random().toString(36).slice(2, 9)}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args || {},
        };
      }
    }
  }
  if (usage) yield { type: 'usage', input: usage.promptTokenCount || 0, output: usage.candidatesTokenCount || 0 };
  yield { type: 'finish', reason: 'stop' };
}

/** 统一的入口：按 profile.kind 分发。 */
async function* chatStream({ profile, messages, tools, signal }) {
  if (!profile) throw new LlmError('还没有选择模型配置');
  if (!profile.apiKey && !/localhost|127\.0\.0\.1/.test(profile.baseURL || '')) {
    throw new LlmError('这个模型配置还没有填 API Key，去「设置 → 模型」里填一下', { code: 'no_key' });
  }
  log.debug('llm request', { kind: profile.kind, model: profile.model, msgs: messages.length, tools: tools?.length || 0 });
  const kind = profile.kind === 'custom' ? 'openai' : profile.kind;
  if (kind === 'anthropic') return yield* streamAnthropic(profile, messages, tools, signal);
  if (kind === 'gemini') return yield* streamGemini(profile, messages, tools, signal);
  return yield* streamOpenAI(profile, messages, tools, signal);
}

/** 连通性测试：发一句最短的话，确认 key / 地址 / 模型名都对。 */
async function testProfile(profile) {
  const started = Date.now();
  let text = '';
  let usage = null;
  for await (const evt of chatStream({
    profile: { ...profile, maxTokens: 32, reasoning: 'off' },
    messages: [{ role: 'user', content: 'ping，只回两个字：可用' }],
    tools: null,
    signal: AbortSignal.timeout(45000),
  })) {
    if (evt.type === 'text') text += evt.text;
    if (evt.type === 'usage') usage = evt;
  }
  return { ok: true, ms: Date.now() - started, reply: text.trim().slice(0, 120), usage };
}

module.exports = { chatStream, testProfile, LlmError, safeJson };