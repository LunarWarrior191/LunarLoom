'use strict';
/**
 * 联网工具：web_search / web_fetch。
 *
 * 桌面版不内置搜索引擎。用户在「设置 → 联网」里配了 Tavily 或自定义端点才可用；
 * 没配就让模型知道「这条路上没有网」，它自然会改用 mc_api 里的本地资料。
 */
const log = require('../core/logger');

/**
 * 超时 + 可取消。用户点「停止」时 ctx.signal 会 abort，
 * 以前这里只挂了固定超时，于是停止要干等 30 秒（抓网页）/ 180 秒（生图）。
 */
function timedSignal(ctx, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!ctx?.signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([ctx.signal, timeout]) : timeout;
}

async function searchTavily(cfg, query, max = 5, ctx) {
  const base = String(cfg.web.baseURL || 'https://api.tavily.com').replace(/\/+$/, '');
  const res = await fetch(`${base}/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.web.apiKey}` },
    body: JSON.stringify({ query, max_results: max, search_depth: 'basic' }),
    signal: timedSignal(ctx, 30000),
  });
  if (!res.ok) throw new Error(`搜索接口 ${res.status}`);
  const data = await res.json();
  const results = (data.results || []).map((r) => `- ${r.title}\n  ${r.url}\n  ${String(r.content || '').slice(0, 300)}`);
  return results.join('\n\n') || '没有结果';
}

async function searchSerper(cfg, query, max = 5, ctx) {
  const base = String(cfg.web.baseURL || 'https://google.serper.dev').replace(/\/+$/, '');
  const res = await fetch(`${base}/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-API-KEY': cfg.web.apiKey },
    body: JSON.stringify({ q: query, num: max }),
    signal: timedSignal(ctx, 30000),
  });
  if (!res.ok) throw new Error(`搜索接口 ${res.status}`);
  const data = await res.json();
  return (data.organic || []).map((r, i) => `${i + 1}. ${r.title}\n   ${r.link}\n   ${String(r.snippet || '').slice(0, 300)}`).join('\n') || '没有结果';
}

const webSearch = {
  name: 'web_search',
  description: '联网搜索。只有在配置了搜索接口时才可用，用来查最新的 Minecraft API 变化或报错原因。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      max: { type: 'integer' },
    },
    required: ['query'],
  },
  async run(args, ctx) {
    const cfg = ctx.config;
    if (!cfg.web?.enabled || !cfg.web?.apiKey) {
      return { ok: false, content: '这个程序没有配置搜索接口（设置 → 联网）。可以改用 mc_api 的本地资料，或者凭已有知识继续。' };
    }
    try {
      const text = cfg.web.provider === 'serper'
        ? await searchSerper(cfg, args.query, args.max || 5, ctx)
        : await searchTavily(cfg, args.query, args.max || 5, ctx);
      return { ok: true, content: text };
    } catch (err) {
      if (err.name === 'AbortError') return { ok: false, content: '（已取消）搜索被用户停掉了。' };
      log.warn('搜索失败：', err.message);
      return { ok: false, content: `搜索失败：${err.message}` };
    }
  },
};

const webFetch = {
  name: 'web_fetch',
  description: '抓一个网页并转成纯文本（前 8000 字）。查文档用。',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string' } },
    required: ['url'],
  },
  async run(args, ctx) {
    try {
      const res = await fetch(args.url, {
        headers: { 'user-agent': 'Mozilla/5.0 LunarLoom' },
        signal: timedSignal(ctx, 30000),
        redirect: 'follow',
      });
      if (!res.ok) return { ok: false, content: `抓取失败 ${res.status}` };
      const type = res.headers.get('content-type') || '';
      const raw = await res.text();
      if (!/html|xml|text/.test(type)) return { ok: false, content: `不是文本内容（${type}）` };
      const text = raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim();
      return { ok: true, content: text.slice(0, 8000) };
    } catch (err) {
      if (err.name === 'AbortError') return { ok: false, content: '（已取消）抓取被用户停掉了。' };
      return { ok: false, content: `抓取失败：${err.message}` };
    }
  },
};

module.exports = { tools: [webSearch, webFetch], tool: webSearch };