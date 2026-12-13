'use strict';
/**
 * 帮手工具 subagent。
 *
 * 网站上叫「集群」：这一轮最多同时派几个帮手，把互不依赖的活（画一批贴图、
 * 写一堆配方、查一套 API 用法）分出去并行做。
 *
 * 桌面版把它做成受控的子代理：只给只读工具 + 写文件权限，深度限一层，
 * 输出收敛成一段结论返回给主代理 —— 不共享完整上下文，省 token 也不会互相打乱。
 */

const subagent = {
  name: 'subagent',
  description: '派一个帮手去独立完成一件具体小事（画一组贴图、写一组配方、查一段 API），返回结论。适合可以并行、互不依赖的活。',
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string', description: '要它做什么，写清楚验收标准' },
      tools: {
        type: 'array',
        items: { type: 'string' },
        description: '给它哪些工具，默认 read/ls/grep/glob',
      },
    },
    required: ['task'],
  },
  async run(args, ctx) {
    if (!ctx.runSubagent) return { ok: false, content: '当前不支持派帮手' };
    const result = await ctx.runSubagent({
      task: String(args.task || '').slice(0, 2000),
      tools: Array.isArray(args.tools) ? args.tools : ['read', 'ls', 'grep', 'glob'],
    });
    return {
      ok: result.ok !== false,
      content: result.content || '（帮手没有返回内容）',
      meta: { kind: 'subagent' },
    };
  },
};

module.exports = { tool: subagent };