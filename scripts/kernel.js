'use strict';
/**
 * 内核韧性测试：模型不听话的时候会怎样。
 *
 *   node scripts/kernel.js
 *
 * 正常的模型回合 e2e 已经跑过了。这里专门喂坏输入：
 * 不存在的工具名、参数是半截 JSON、interface 抖动、用户中途喊停、
 * 上下文塞满、步数用完。要的结论只有一条 —— 内核不崩，而且把话说明白交回给模型，
 * 让它下一轮有机会自己改对。
 *
 * 模型这一层是直接替换 llm.chatStream 的（线上的三种格式在 e2e / texture-api 里验过），
 * 这里只测内核自己的逻辑。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-kernel-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');
// 这个脚本故意制造错误（猜错工具名、接口抖动、界面回调炸掉），日志只会淹掉断言结果
process.env.LUNAR_QUIET = '1';

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

/** 把一段剧本变成 chatStream 的假实现：每调用一次就往下走一步。 */
function scripted(steps) {
  let i = 0;
  return async function* fakeChatStream() {
    const step = steps[Math.min(i, steps.length - 1)];
    i += 1;
    if (typeof step === 'function') { yield* step(); return; }
    for (const evt of step) yield evt;
  };
}

async function main() {
  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const config = require(path.join(ROOT, 'electron/core/config'));
  config.patch({
    llm: {
      activeProfileId: 'k',
      profiles: [{
        id: 'k', name: 'K', kind: 'openai', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k',
        model: 'k', contextWindow: 128000, maxTokens: 2048, temperature: 0, reasoning: 'off',
        headers: {}, toolMode: 'native',
      }],
    },
    image: { enabled: false, kind: 'procedural' },
    kernel: { maxSteps: 6, retryLimit: 1, subagentMax: 1 },
  });

  const llm = require(path.join(ROOT, 'electron/llm/client'));
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const { Kernel } = require(path.join(ROOT, 'electron/kernel/agent'));

  const project = store.create({ name: '内核测试', target: targets.BEDROCK, modid: 'kerneltest' });
  const ws = dirs.projectWorkspace(project.id);
  fs.mkdirSync(path.join(ws, 'BP'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'BP/manifest.json'), '{"header":{}}');

  const realStream = llm.chatStream;
  const make = () => {
    const events = [];
    const kernel = new Kernel({
      project: store.get(project.id),
      config: config.get(),
      workspace: ws,
      emit: (e) => events.push(e),
    });
    return { kernel, events };
  };

  /* ---------------------------------------------------------- 1. 不存在的工具 */
  llm.chatStream = scripted([
    [
      { type: 'text', text: '我先画张贴图。' },
      // 名字打错了一点：要能猜出用户（这里是模型）想干什么
      { type: 'tool_call', id: 'c1', name: 'mc_textur', arguments: { path: 'a.png', prompt: '红宝石' } },
    ],
    [{ type: 'text', text: '好吧，换个方式。' }],
  ]);
  let { kernel, events } = make();
  let out = await kernel.run('做个东西');
  const unknownDone = events.find((e) => e.type === 'tool_done' && e.id === 'c1');
  const backToModel = kernel.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c1');
  check('未知工具不会让一轮崩掉', out.how === 'done', out.how);
  check('未知工具被标记失败', unknownDone?.ok === false);
  check('界面上写的是「没有这个工具」', unknownDone?.summary === '没有这个工具', String(unknownDone?.summary));
  check('回给模型的话里带相近建议',
    /没有叫 mc_textur 的工具/.test(String(backToModel?.content || ''))
    && /mc_texture/.test(String(backToModel?.content || '')),
    String(backToModel?.content || '').slice(0, 70));
  check('工具报错之后模型还能继续下一圈', out.text.includes('换个方式'), out.text.slice(0, 30));

  /* ---------------------------------------------------------- 2. 参数是半截 JSON */
  llm.chatStream = scripted([
    [{ type: 'tool_call', id: 'c2', name: 'write', arguments: { _raw: '{"path":"a.txt","content":"x"' } }],
    [{ type: 'text', text: '写好了。' }],
  ]);
  ({ kernel, events } = make());
  out = await kernel.run('写个文件');
  const badArgs = events.find((e) => e.type === 'tool_done' && e.id === 'c2');
  check('参数不成形时工具仍然执行且不崩', out.how === 'done', out.how);
  check('工具把「缺参数」说清楚了', badArgs?.ok === false, String(badArgs?.summary || '').slice(0, 60));

  /* ---------------------------------------------------------- 3. 提示词协议模式 */
  config.patch({ llm: { profiles: [{ ...config.get().llm.profiles[0], toolMode: 'prompt' }] } });
  llm.chatStream = scripted([
    [{
      type: 'text',
      text: '我看看目录。\n```tool\n{"name":"ls","arguments":{"depth":1}}\n```\n看完了。',
    }],
    [{ type: 'text', text: '结束。' }],
  ]);
  ({ kernel, events } = make());
  out = await kernel.run('看看有什么');
  const protoTool = events.find((e) => e.type === 'tool_done' && e.name === 'ls');
  check('提示词协议里的工具调用被执行', !!protoTool && protoTool.ok === true);
  check('协议块不会漏进正文',
    !events.some((e) => e.type === 'say' && /```tool/.test(e.text)),
    events.filter((e) => e.type === 'say').map((e) => e.text.slice(0, 20)).join(' / '));
  config.patch({ llm: { profiles: [{ ...config.get().llm.profiles[0], toolMode: 'native' }] } });

  /* ---------------------------------------------------------- 4. 接口抖动会重试 */
  let calls = 0;
  llm.chatStream = async function* flaky() {
    calls += 1;
    if (calls === 1) {
      const err = new Error('socket hang up');
      err.retryable = true;
      throw err;
    }
    yield { type: 'text', text: '第二次成了。' };
  };
  ({ kernel, events } = make());
  out = await kernel.run('抖一下');
  check('可重试的错误会自动重试', out.how === 'done' && out.text.includes('第二次成了'), `${calls} 次调用`);
  check('重试时给用户一句提示',
    events.some((e) => e.type === 'notice' && /重试/.test(e.text)),
    events.filter((e) => e.type === 'notice').map((e) => e.text).join(' / ').slice(0, 60));

  /* ---------------------------------------------------------- 5. 不可重试的错误 */
  llm.chatStream = async function* broken() {
    const err = new Error('401 Unauthorized');
    err.status = 401;
    throw err;
  };
  ({ kernel, events } = make());
  out = await kernel.run('key 错了');
  check('鉴权失败判成 failed', out.how === 'failed', out.how);
  const failed = events.find((e) => e.type === 'failed');
  check('失败信息说人话（指向设置里的 key）', /API Key|设置/.test(String(failed?.error || '')), String(failed?.error || '').slice(0, 50));

  /* ---------------------------------------------------------- 6. 步数用尽 */
  llm.chatStream = scripted([[{ type: 'tool_call', id: 'loop', name: 'ls', arguments: {} }]]);
  ({ kernel, events } = make());
  out = await kernel.run('一直调工具');
  check('步数用尽会收手', out.how === 'max_steps', out.how);
  const loops = events.filter((e) => e.type === 'tool_done').length;
  check('步数上限被遵守', loops <= 6, `${loops} 次工具调用`);

  /* ---------------------------------------------------------- 7. 中途停止 */
  let release;
  llm.chatStream = async function* forever() {
    yield { type: 'text', text: '开始…' };
    await new Promise((r) => { release = r; });
    yield { type: 'tool_call', id: 'late', name: 'ls', arguments: {} };
  };
  ({ kernel, events } = make());
  const running = kernel.run('跑到一半');
  await new Promise((r) => setTimeout(r, 60));
  kernel.stop();
  if (release) release();
  out = await running;
  check('停止后这一轮结束', out.how === 'stopped', out.how);
  check('停止后不再执行后续工具', !events.some((e) => e.type === 'tool_done' && e.id === 'late'));

  /* ---------------------------------------------------------- 7b. 停止要停到帮手 */
  // 主对话派了个帮手（子代理），帮手在那边慢慢写文件。用户点停止：
  // 以前只停主对话，帮手照样在后台改文件、跑编译 —— 等于没停。
  let childDone = false;
  llm.chatStream = async function* withSubagent(opts) {
    // 帮手那一层拿不到 subagent 工具（不许再派人），用它区分主人和帮手
    const names = (opts.tools || []).map((t) => t.function?.name || t.name);
    const isChild = !names.includes('subagent');
    if (isChild) {
      // 帮手的回合：像真的流式请求那样，卡住直到 signal 被 abort
      await new Promise((resolve, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
      childDone = true;
      yield { type: 'text', text: '帮手干完了' };
      return;
    }
    const asked = opts.messages.some((m) => m.role === 'tool');
    if (asked) { yield { type: 'text', text: '好，收工。' }; return; }
    yield { type: 'tool_call', id: 'sub1', name: 'subagent', arguments: { task: '你是帮手，去写一个文件' } };
  };
  ({ kernel, events } = make());
  const withChild = kernel.run('派个人去干活');
  await new Promise((r) => setTimeout(r, 120));
  check('派出去之后主人知道帮手还在跑', kernel.children.size === 1, `${kernel.children.size} 个帮手`);
  const childObj = [...kernel.children][0];
  kernel.stop();
  out = await withChild;
  check('停止后这一轮结束（带帮手时）', out.how === 'stopped', out.how);
  check('停止会连带叫停帮手', childObj.stopRequested === true);
  check('叫停之后不再等帮手跑完', childDone === false);
  check('帮手自己也收了尾', events.some((e) => e.type === 'run_end' && e.agent && e.how === 'stopped'),
    events.filter((e) => e.type === 'run_end').map((e) => `${e.agent || 'main'}:${e.how}`).join(','));
  check('帮手清空后不占名额', kernel.children.size === 0, `${kernel.children.size} 个`);

  /* ---------------------------------------------------------- 8. 上下文压缩 */
  config.patch({ llm: { profiles: [{ ...config.get().llm.profiles[0], contextWindow: 1200 }] } });
  let compacted = false;
  llm.chatStream = async function* (opts) {
    // 压缩请求带着 compact 的 system 提示词
    if (/压缩|笔记|summar/i.test(String(opts.messages?.[0]?.content || ''))) {
      compacted = true;
      yield { type: 'text', text: '工程笔记：做了红宝石方块，还差配方。' };
      return;
    }
    yield { type: 'text', text: '继续。' };
  };
  ({ kernel, events } = make());
  for (let i = 0; i < 12; i += 1) kernel.messages.push({ role: 'user', content: '很长的一段话'.repeat(60) });
  out = await kernel.run('接着做');
  check('上下文满了会去做压缩', compacted);
  check('压缩后历史被换成工程笔记',
    kernel.messages.some((m) => /工程笔记/.test(String(m.content))),
    `${kernel.messages.length} 条历史`);
  check('压缩后最近几条对话还在', kernel.messages.length >= 3, `${kernel.messages.length} 条`);

  /* ---------------------------------------------------------- 9. 压缩失败也不能崩 */
  config.patch({ llm: { profiles: [{ ...config.get().llm.profiles[0], contextWindow: 1200 }] } });
  llm.chatStream = async function* (opts) {
    if (/压缩|笔记|summar/i.test(String(opts.messages?.[0]?.content || ''))) throw new Error('压缩请求挂了');
    yield { type: 'text', text: '照样继续。' };
  };
  ({ kernel, events } = make());
  for (let i = 0; i < 12; i += 1) kernel.messages.push({ role: 'user', content: '也是一段很长的话'.repeat(60) });
  out = await kernel.run('压缩挂了也要继续');
  check('压缩失败时退回硬截断', out.how === 'done', out.how);
  check('硬截断之后上下文确实变小了', kernel.messages.length < 13, `${kernel.messages.length} 条`);

  /* ---------------------------------------------------------- 10. 事件出口抛异常 */
  const badKernel = new Kernel({
    project: store.get(project.id),
    config: config.get(),
    workspace: ws,
    emit: () => { throw new Error('界面那边炸了'); },
  });
  llm.chatStream = scripted([[{ type: 'text', text: '照常跑。' }]]);
  out = await badKernel.run('界面出错也要跑完');
  check('界面事件抛异常不影响内核', out.how === 'done', out.how);

  llm.chatStream = realStream;
  fs.rmSync(TMP, { recursive: true, force: true });
  const failedItems = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failedItems.length}/${results.length} 通过`);
  if (failedItems.length) {
    console.log(`失败项：${failedItems.map((x) => `${x.name}${x.extra ? `（${x.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('内核测试崩了：', err);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exitCode = 2;
});