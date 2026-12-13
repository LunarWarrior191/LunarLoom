'use strict';
/**
 * 编译工具 mc_build。
 *
 * 对 Java 系 = 真跑一遍 gradle build；对基岩版 = 打 .mcaddon。
 * 日志一行一行往界面上推（和网站上「正在编译」那张卡一样），失败时把错误摘要
 * 连同日志尾巴一起交给模型，它才有机会自己修。
 */
const path = require('node:path');
const build = require('../mc/build');
const { detectLoader } = require('./check');

const tool = {
  name: 'mc_build',
  description: '真正编译这个模组：跑 gradle 出 jar，或把基岩版附加包打成 .mcaddon。改完代码要跑一次确认能过。',
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'gradle 任务，默认 build' },
    },
  },
  async run(args, ctx) {
    const loader = ctx.project?.meta?.loader || detectLoader(ctx.workspace);
    const target = ctx.project?.target || { loader, version: ctx.project?.meta?.mc, java: ctx.project?.meta?.java || 17 };
    const started = Date.now();
    ctx.emit?.({ type: 'notice', text: loader === 'bedrock' ? '正在打包基岩版附加包…' : '正在编译（第一次会下载依赖，可能久一点）' });

    let logLines = 0;
    const result = await build.build({
      dir: ctx.workspace,
      target: { ...target, loader },
      meta: { modid: ctx.project?.meta?.modid, name: ctx.project?.name },
      signal: ctx.signal,
      onLog: (line) => {
        logLines += 1;
        // 每行都往前端推一次会让界面卡，10 行一次或者明显是错误行时立刻推
        if (logLines % 8 === 0 || /error:|FAILED|BUILD/.test(line)) {
          ctx.emit?.({ type: 'build_log', line });
        }
      },
      onProgress: (p) => ctx.emit?.({ type: 'progress', ...p }),
    });

    if (result.ok) {
      return {
        ok: true,
        content: `编译通过（${((Date.now() - started) / 1000).toFixed(1)} 秒）。产物：${path.basename(result.artifact)}`,
        meta: { kind: result.kind === 'mcaddon' ? 'zip' : 'jar', artifact: result.artifact, duration: Date.now() - started },
      };
    }
    const errors = (result.errors || []).slice(0, 8).join('\n');
    const tail = (result.log || '').split('\n').slice(-30).join('\n');
    return {
      ok: false,
      content: `编译失败（退出码 ${result.code}）。\n${errors || '（没从日志里认出明确的错误行）'}\n\n日志最后 30 行：\n${tail}`,
      meta: { kind: 'build_failed', errors: result.errors || [] },
    };
  },
};

module.exports = { tool };