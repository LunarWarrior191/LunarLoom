'use strict';
/**
 * 工具注册表。
 *
 * 一个工具 = { name, description, parameters(JSON Schema), run(args, ctx) }。
 * 这里负责两件事：
 *   1. 按当前工程/配置决定哪些工具可用（没配联网就没有 web_search，基岩版没有 mc_build 的 java 分支）；
 *   2. 统一的执行入口：计时、日志、错误收敛成 {ok, content, meta}。
 */
const log = require('../core/logger');

const fsTools = require('./fs');
const { tool: textureTool } = require('./texture');
const { tool: readImageTool } = require('./image');
const { tool: modelTool } = require('./model');
const { tool: apiTool } = require('./mcapi');
const { tool: checkTool } = require('./check');
const { tool: buildTool } = require('./build');
const { tool: shellTool } = require('./shell');
const { tool: subagentTool } = require('./subagent');
const todoTools = require('./todo');
const webTools = require('./web');

const CORE = [
  ...fsTools.tools,
  textureTool,
  readImageTool,
  modelTool,
  checkTool,
  buildTool,
  apiTool,
  ...todoTools.tools,
  subagentTool,
];

/**
 * 所有「实现存在」的工具。
 *
 * registry() 决定这一轮**给模型看哪些**（没配联网就不给 web，子代理里不给 bash）；
 * 但 execute() 必须认得出全部实现 —— 否则模型按清单调 bash，回来却被告知
 * 「没有叫 bash 的工具」。该不该跑由内核的 allowed 集合把关，不在这里。
 */
const IMPLEMENTED = [...CORE, shellTool, ...webTools.tools];

const BY_NAME = new Map(CORE.map((t) => [t.name, t]));
const ALL_BY_NAME = new Map(IMPLEMENTED.map((t) => [t.name, t]));

function registry({ config, allowShell = true, allowWeb = true, allowSubagent = true } = {}) {
  const list = [...CORE];
  if (allowShell) list.push(shellTool);
  if (allowWeb && config?.web?.enabled && config?.web?.apiKey) list.push(...webTools.tools);
  if (!allowSubagent) {
    const idx = list.findIndex((t) => t.name === 'subagent');
    if (idx >= 0) list.splice(idx, 1);
  }
  return list;
}

/** 给模型看的工具清单（去掉 run，只留 schema）。 */
function schemas(tools) {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

/**
 * 执行一个工具调用。
 * 任何异常都变成 {ok:false, content:'...'}，绝不把异常抛给模型循环。
 */
/** 名字打错时给几个相近的候选（模型很吃这一套）。 */
function suggest(name) {
  const near = [...ALL_BY_NAME.keys()].filter((k) => k.includes(name) || name.includes(k)).slice(0, 4);
  return near;
}

async function execute(name, args, ctx) {
  const tool = ALL_BY_NAME.get(name);
  if (!tool) {
    const near = suggest(name);
    return {
      ok: false,
      content: `没有叫 ${name} 的工具。${near.length ? `你是不是想用：${near.join(' / ')}` : ''}`,
      meta: { kind: 'unknown_tool' },
    };
  }
  const started = Date.now();
  try {
    const result = await tool.run(args || {}, ctx);
    const out = {
      ok: result?.ok !== false,
      content: String(result?.content ?? ''),
      meta: result?.meta || {},
      ms: Date.now() - started,
    };
    log.debug(`tool ${name} ${out.ok ? 'ok' : 'fail'} ${out.ms}ms`);
    return out;
  } catch (err) {
    log.warn(`工具 ${name} 抛出异常：`, err.message);
    return { ok: false, content: `工具执行失败：${err.message}`, meta: { kind: 'error' }, ms: Date.now() - started };
  }
}

function has(name) {
  return ALL_BY_NAME.has(name);
}

module.exports = { registry, schemas, execute, has, suggest, CORE, IMPLEMENTED, BY_NAME, ALL_BY_NAME };