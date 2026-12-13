'use strict';
/**
 * 计划与待办：todo_write / goal。
 *
 * 网站上它是输入框上方那条「经验条」：格子 = 步数，右上角 3/7 = 做到第几步。
 * 桌面版照搬了这个交互，所以工具只需要维护一份结构化的待办表即可。
 */

const todoWrite = {
  name: 'todo_write',
  description: '维护这次任务的待办清单（界面上会显示成经验条）。开工时写一份，每完成一项就更新一次。',
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: '完整的待办列表（整份替换，不是追加）',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '一步要做的事，短句' },
            done: { type: 'boolean', description: '这步做完了没有' },
          },
          required: ['text'],
        },
      },
    },
    required: ['items'],
  },
  async run(args, ctx) {
    const items = (Array.isArray(args.items) ? args.items : [])
      .filter((x) => x && typeof x.text === 'string' && x.text.trim())
      .slice(0, 20)
      .map((x) => ({ text: x.text.trim().slice(0, 120), done: !!x.done }));
    if (!items.length) return { ok: false, content: 'items 不能为空' };
    ctx.setTodos?.(items);
    const done = items.filter((x) => x.done).length;
    return { ok: true, content: `待办已更新：${done}/${items.length} 完成`, meta: { kind: 'todo', items } };
  },
};

const goal = {
  name: 'update_goal',
  description: '记下这次要交付的最终目标（一句话），界面顶栏会显示。目标变了就再调一次。',
  parameters: {
    type: 'object',
    properties: { goal: { type: 'string', description: '一句话目标' } },
    required: ['goal'],
  },
  async run(args, ctx) {
    const text = String(args.goal || '').trim().slice(0, 200);
    if (!text) return { ok: false, content: 'goal 不能为空' };
    ctx.setGoal?.(text);
    return { ok: true, content: `目标已记录：${text}` };
  },
};

module.exports = { tools: [todoWrite, goal] };