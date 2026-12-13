'use strict';
/**
 * 工具层契约测试。
 *
 *   node scripts/tools.js
 *
 * 模型能做的每件事都经过这些工具。这个脚本把每个工具都用一遍：
 * 正常用法要出对的东西，越界/坏参数要出「人话报错」而不是异常 ——
 * 模型的下一轮是靠这些报错自我修正的。
 *
 * 不碰用户数据：工作区建在系统临时目录，用完删掉。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-tools-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

async function main() {
  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();

  const store = require(path.join(ROOT, 'electron/projects/store'));
  const tools = require(path.join(ROOT, 'electron/tools'));
  const config = require(path.join(ROOT, 'electron/core/config'));
  config.patch({ web: { enabled: false, apiKey: '' } });

  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const project = store.create({ name: '工具测试', target: targets.BEDROCK, modid: 'tooltest' });
  const ws = dirs.projectWorkspace(project.id);
  fs.mkdirSync(path.join(ws, 'src', 'deep', 'nest'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'A.java'), 'class A {\n  int x = 1;\n}\n');
  fs.writeFileSync(path.join(ws, 'src', 'deep', 'nest', 'B.java'), 'class B {}\n');
  fs.writeFileSync(path.join(ws, 'notes.md'), '# 笔记\n红色那版更好看\n');

  const ctx = {
    workspace: ws,
    project,
    config: config.get(),
    signal: null,
    emit: () => {},
  };
  const run = (name, args) => tools.execute(name, args, ctx);

  /* ---------------------------------------------------------- 文件 */
  let r = await run('ls', {});
  check('ls 列出目录', r.ok && r.content.includes('src/'), String(r.content).split('\n')[0]);

  r = await run('read', { path: 'src/A.java' });
  check('read 带回行号', r.ok && /1\| class A/.test(r.content), r.content.split('\n')[0]);

  r = await run('read', { path: 'src/A.java', offset: 2, limit: 1 });
  check('read 支持分段', r.ok && r.content.includes('int x = 1') && !r.content.includes('class A'));

  r = await run('read', { path: 'src/nope.java' });
  check('read 不存在时提示同目录文件', !r.ok && r.content.includes('A.java'), r.content.split('\n')[0]);

  r = await run('write', { path: 'src/New.java', content: 'class New {}\n' });
  check('write 建新文件', r.ok && fs.existsSync(path.join(ws, 'src/New.java')));

  r = await run('edit', { path: 'src/New.java', old_string: 'class New', new_string: 'class Newer' });
  check('edit 改内容', r.ok && fs.readFileSync(path.join(ws, 'src/New.java'), 'utf8').includes('Newer'));

  r = await run('edit', { path: 'src/New.java', old_string: '完全不存在的这句话', new_string: 'x' });
  check('edit 改到不存在的原文会报错', !r.ok && r.content.includes('找不到'), r.content.split('\n')[0]);

  r = await run('glob', { pattern: '**/*.java' });
  check('glob 匹配到两个 java', r.ok && r.content.includes('A.java') && r.content.includes('B.java'), r.content.split('\n')[0]);

  r = await run('grep', { pattern: '红色' });
  check('grep 搜到中文', r.ok && r.content.includes('notes.md'), r.content.split('\n')[0]);

  r = await run('grep', { pattern: '不存在的词' });
  check('grep 没命中时给明确结论', r.ok && /没有|找不到|0 /.test(r.content), r.content.split('\n')[0]);

  r = await run('delete', { path: 'src/New.java' });
  check('delete 删得掉', r.ok && !fs.existsSync(path.join(ws, 'src/New.java')));

  r = await run('read', { path: '../../../etc/passwd' });
  check('越界读被拦住', !r.ok, r.content.split('\n')[0]);

  r = await run('write', { path: '../outside.txt', content: 'x' });
  check('越界写被拦住', !r.ok);

  /* ---------------------------------------------------------- 贴图 / 模型 */
  r = await run('mc_texture', { path: 'src/pack.png', prompt: '发光的绿宝石', kind: 'item', size: 16 });
  check('mc_texture 出图', r.ok && fs.existsSync(path.join(ws, 'src/pack.png')), r.content.split('\n')[0]);
  const png = require(path.join(ROOT, 'electron/core/png'));
  const img = png.decode(fs.readFileSync(path.join(ws, 'src/pack.png')));
  check('贴图尺寸正确', img.width === 16 && img.height === 16, `${img.width}×${img.height}`);
  let opaque = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 32) opaque += 1;
  check('物品贴图是透明底', opaque > 0 && opaque < 16 * 16, `${opaque}/${16 * 16} 个不透明像素`);

  r = await run('read_image', { path: 'src/pack.png' });
  check('read_image 认出刚画的图', r.ok && r.content.includes('16×16'));

  r = await run('mc_model', { kind: 'item', namespace: 'tooltest', name: 'gem' });
  check('mc_model 出物品模型', r.ok && fs.existsSync(path.join(ws, 'src/main/resources/assets/tooltest/models/item/gem.json')));

  r = await run('mc_model', { kind: 'bbmodel', namespace: 'tooltest', name: 'gem_block', size: [16, 16, 16] });
  const bb = path.join(ws, 'gem_block.bbmodel');
  check('mc_model 出 bbmodel', r.ok && fs.existsSync(bb));
  const bbJson = JSON.parse(fs.readFileSync(bb, 'utf8'));
  check('bbmodel 结构可用', bbJson.meta && Array.isArray(bbJson.elements) && bbJson.elements.length > 0,
    `${bbJson.elements.length} 个元素`);

  r = await run('mc_model', { kind: 'block', namespace: 'tooltest', name: 'gem_block', form: 'cube_all' });
  const blockFile = path.join(ws, 'src/main/resources/assets/tooltest/models/block/gem_block.json');
  const blockJson = JSON.parse(fs.readFileSync(blockFile, 'utf8'));
  check('mc_model 出方块模型', r.ok && blockJson.parent === 'block/cube_all', blockJson.parent);
  check('方块贴图自动补上命名空间', String(blockJson.textures?.all).startsWith('tooltest:block/'), blockJson.textures?.all);

  r = await run('mc_model', { kind: 'block', namespace: 'tooltest', name: 'fancy', form: 'cube_bottom_top',
    textures: { top: 'fancy_top', bottom: 'fancy_bottom', side: 'fancy_side' } });
  const fancyJson = JSON.parse(fs.readFileSync(
    path.join(ws, 'src/main/resources/assets/tooltest/models/block/fancy.json'), 'utf8'));
  check('方块模型能上下不同', fancyJson.parent === 'block/cube_bottom_top'
    && Object.keys(fancyJson.textures || {}).length === 3, Object.keys(fancyJson.textures || {}).join('+'));

  r = await run('mc_model', { kind: 'blockstate', namespace: 'tooltest', name: 'gem_block' });
  const stateJson = JSON.parse(fs.readFileSync(
    path.join(ws, 'src/main/resources/assets/tooltest/blockstates/gem_block.json'), 'utf8'));
  check('mc_model 出 blockstate', stateJson.variants && stateJson.variants['']?.model === 'tooltest:block/gem_block',
    stateJson.variants?.['']?.model);

  r = await run('mc_model', { kind: 'item', namespace: 'tooltest', name: 'gem', handheld: true });
  const itemJson = JSON.parse(fs.readFileSync(
    path.join(ws, 'src/main/resources/assets/tooltest/models/item/gem.json'), 'utf8'));
  check('手持物品用 item/handheld', itemJson.parent === 'item/handheld', itemJson.parent);

  /* ---------------------------------------------------------- 知识 / 检查 / 编译 */
  r = await run('mc_api', { query: '1.21.1 fabric' });
  check('mc_api 回答版本问题', r.ok && r.content.length > 10, String(r.content).split('\n')[0]);

  r = await run('mc_check', {});
  check('mc_check 跑得通', typeof r.ok === 'boolean' && r.content.length > 0, String(r.content).split('\n')[0]);

  r = await run('mc_build', {});
  check('mc_build 在没有工程骨架时给出说明而不是崩', typeof r.content === 'string');

  /* ---------------------------------------------------------- 待办 */
  r = await run('todo_write', { items: [{ text: '第一步', done: false }, { text: '第二步', done: true }] });
  check('todo_write 记下清单', r.ok && Array.isArray(ctx.project.todos), '');

  /* ---------------------------------------------------------- Shell 黑名单 */
  r = await run('bash', { command: 'echo hello' });
  // 这个测试环境禁止派生带管道的子进程，所以这里两种结果都算正常：
  // 要么真的跑出 hello，要么明确报出为什么起不来（不能再是光秃秃一个 -1）。
  const ranFine = r.ok && r.content.includes('hello');
  const explained = !r.ok && /启动失败|退出码/.test(r.content) && r.content.length > 12;
  check('bash 要么跑通、要么把失败原因说清楚', ranFine || explained, r.content.split('\n').slice(0, 2).join(' / '));

  r = await run('bash', { command: 'rm -rf /' });
  check('bash 拦住危险命令', !r.ok, r.content.split('\n')[0]);

  r = await run('bash', { command: 'format c:' });
  check('bash 拦住 format', !r.ok);

  /* ---------------------------------------------------------- 未配置的工具 */
  r = await run('web_search', { query: 'test' });
  check('没配联网时 web_search 明确拒绝', !r.ok && /没有|未|设置/.test(r.content), r.content.split('\n')[0]);

  /* ---------------------------------------------------------- 停止要停得住 */
  // 起一个「永远不回话」的接口，模拟卡住的生图/搜索请求：
  // 用户点停止后必须马上回来，不能干等 30 秒。
  const http = require('node:http');
  const hang = http.createServer(() => { /* 故意不回应 */ });
  await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const hangURL = `http://127.0.0.1:${hang.address().port}`;

  const withSignal = (ms) => {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), ms);
    return { ctx: { ...ctx, config: config.get(), signal: ctl.signal } };
  };

  config.patch({ web: { enabled: true, provider: 'tavily', baseURL: hangURL, apiKey: 'x' } });
  {
    const started = Date.now();
    const res2 = await tools.execute('web_search', { query: 'minecraft api' }, withSignal(60).ctx);
    const cost = Date.now() - started;
    check('web_search 点停止后马上收手', cost < 3000, `用了 ${cost} ms`);
    check('web_search 取消时说清是被停了', /已取消/.test(String(res2.content)), String(res2.content).slice(0, 24));
  }
  {
    const started = Date.now();
    const res2 = await tools.execute('web_fetch', { url: `${hangURL}/slow` }, withSignal(60).ctx);
    const cost = Date.now() - started;
    check('web_fetch 点停止后马上收手', cost < 3000, `用了 ${cost} ms`);
    check('web_fetch 取消时说清是被停了', /已取消/.test(String(res2.content)), String(res2.content).slice(0, 24));
  }
  {
    // 生图接口也一样：绝不退回本地那张 `补一张`
    config.patch({ image: { enabled: true, kind: 'openai', baseURL: hangURL, apiKey: 'x', model: 'gpt-image-1' } });
    const started = Date.now();
    const res2 = await tools.execute('mc_texture', { path: 'src/t.png', prompt: '红宝石' }, withSignal(60).ctx);
    const cost = Date.now() - started;
    check('mc_texture 点停止后马上收手', cost < 3000, `用了 ${cost} ms`);
    check('mc_texture 取消时不偷偷补一张本地图', !/已用本地|补一张/.test(String(res2.content)), String(res2.content).slice(0, 24));
  }
  hang.close();
  config.patch({ web: { enabled: false, apiKey: '' }, image: { enabled: false, kind: 'procedural' } });

  r = await run('mc_teleport', { x: 1 });
  check('不存在的工具名给出相近建议', !r.ok && r.content.includes('没有叫'));

  /* ---------------------------------------------------------- 注册表 */
  const list = tools.registry({ config: config.get() });
  check('注册表给出工具清单', list.length >= 15 && list.every((t) => t.name && t.parameters));
  const bare = tools.registry({ config: config.get(), allowShell: false, allowSubagent: false });
  check('可以裁掉 shell 与子代理', !bare.some((t) => t.name === 'bash') && !bare.some((t) => t.name === 'subagent'));
  const schemas = tools.schemas(list);
  check('schema 不含 run 函数', schemas.every((s) => typeof s.name === 'string' && s.run === undefined));

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((f) => `${f.name}${f.extra ? `（${f.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('工具测试崩了：', err);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 2;
});