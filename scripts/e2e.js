'use strict';
/**
 * 端到端自测。
 *
 *   node scripts/e2e.js
 *
 * 起一个假模型服务 → 建一个基岩版工程（不需要 JDK）→ 让内核跑完一轮
 * 「写方块 + 画贴图 + 写语言 + 检查 + 编译」→ 逐条断言文件与事件。
 *
 * 走的是生产代码的同一套模块（config / kernel / tools / scaffold），只是把数据目录
 * 指到 .e2e-data，不碰用户真实数据。
 */
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, '.e2e-data');
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
process.env.LUNAR_DATA_DIR = DATA;

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

async function main() {
  const { start } = require(path.join(ROOT, 'tools/mock-llm-server.cjs'));
  const mock = await start(8799);

  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();

  const config = require(path.join(ROOT, 'electron/core/config'));
  config.patch({
    llm: {
      activeProfileId: 'mock',
      profiles: [{
        id: 'mock', name: 'Mock', kind: 'openai',
        baseURL: 'http://127.0.0.1:8799/v1', apiKey: 'mock', model: 'mock-model',
        contextWindow: 128000, maxTokens: 4096, temperature: 0, reasoning: 'off',
        headers: {}, toolMode: 'native',
      }],
    },
    image: { enabled: false, kind: 'procedural' },
  });
  check('配置读写', config.get().llm.profiles[0].id === 'mock');
  check('配置掩码', config.publicView().llm.profiles[0].apiKey.includes('••'));

  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const scaffold = require(path.join(ROOT, 'electron/mc/scaffold'));
  const { Kernel } = require(path.join(ROOT, 'electron/kernel/agent'));
  const toolRegistry = require(path.join(ROOT, 'electron/tools'));

  /* ---------- 1. 脚手架 ---------- */
  const project = store.create({ name: 'E2E 测试模组', target: targets.BEDROCK, modid: 'e2etest' });
  const bedrockScaffold = await scaffold.scaffold({
    dir: dirs.projectWorkspace(project.id),
    target: targets.BEDROCK,
    modid: 'e2etest',
    name: 'E2E 测试模组',
  });
  check('基岩版脚手架', bedrockScaffold.files.length >= 8, `${bedrockScaffold.files.length} 个文件`);
  check('BP/manifest.json 存在', fs.existsSync(path.join(dirs.projectWorkspace(project.id), 'BP/manifest.json')));

  const fabricTarget = targets.get('fabric-1.21.1');
  check('目标矩阵有 fabric-1.21.1', !!fabricTarget);
  const fProject = store.create({ name: 'Fabric 骨架', target: fabricTarget, modid: 'fabricdemo' });
  const fabricScaffold = await scaffold.scaffold({
    dir: dirs.projectWorkspace(fProject.id),
    target: fabricTarget,
    modid: 'fabricdemo',
    name: 'Fabric 骨架',
    packageName: 'com.example.fabricdemo',
  });
  const fws = dirs.projectWorkspace(fProject.id);
  const buildGradle = fs.readFileSync(path.join(fws, 'build.gradle'), 'utf8');
  check('build.gradle 用 fabric-loom', /fabric-loom/.test(buildGradle));
  check('gradle.properties 写了版本', /minecraft_version=1\.21\.1/.test(fs.readFileSync(path.join(fws, 'gradle.properties'), 'utf8')));
  const fabricModJson = JSON.parse(fs.readFileSync(path.join(fws, 'src/main/resources/fabric.mod.json'), 'utf8'));
  check('fabric.mod.json 入口类正确', fabricModJson.entrypoints.main[0] === 'com.example.fabricdemo.FabricMod', fabricModJson.entrypoints.main[0]);
  check('入口 Java 文件存在', fs.existsSync(path.join(fws, scaffold.meta?.entryFile || fabricScaffold.meta.entryFile)));
  check('Java 包名目录正确', fs.existsSync(path.join(fws, 'src/main/java/com/example/fabricdemo')));

  const neoProject = store.create({ name: 'NeoForge 骨架', target: targets.get('neoforge-1.21.1'), modid: 'neodemo' });
  await scaffold.scaffold({
    dir: dirs.projectWorkspace(neoProject.id), target: targets.get('neoforge-1.21.1'), modid: 'neodemo', name: 'NeoMod',
  });
  const neoWs = dirs.projectWorkspace(neoProject.id);
  check('neoforge.mods.toml 存在', fs.existsSync(path.join(neoWs, 'src/main/resources/META-INF/neoforge.mods.toml')));
  check('neoforge 用 moddev 插件', /net\.neoforged\.moddev/.test(fs.readFileSync(path.join(neoWs, 'build.gradle'), 'utf8')));

  /* ---------- 2. 工具：贴图 / 模型 / 检查 ---------- */
  const ctx = {
    workspace: dirs.projectWorkspace(project.id),
    project: { ...store.get(project.id), meta: store.get(project.id).meta },
    config: config.get(),
    signal: new AbortController().signal,
    emit: () => {},
    setTodos: () => {},
  };
  const tex = await toolRegistry.execute('mc_texture', { path: 'RP/textures/blocks/ruby_block.png', prompt: '红色宝石方块', kind: 'block', size: 16 }, ctx);
  check('程序化贴图', tex.ok && fs.existsSync(path.join(ctx.workspace, 'RP/textures/blocks/ruby_block.png')), tex.content);
  const model = await toolRegistry.execute('mc_model', { kind: 'bbmodel', namespace: 'e2etest', name: 'ruby_block', size: [16, 16, 16] }, ctx);
  check('生成 bbmodel', model.ok && fs.existsSync(path.join(ctx.workspace, 'ruby_block.bbmodel')), model.content);
  const look = await toolRegistry.execute('read_image', { path: 'RP/textures/blocks/ruby_block.png' }, ctx);
  check('read_image 报出尺寸与主色', look.ok && /16×16/.test(look.content) && /#/.test(look.content), String(look.content).split('\n')[0]);
  const checkTool = await toolRegistry.execute('mc_check', {}, ctx);
  check('mc_check 给出结论', !!checkTool.content, String(checkTool.content).split('\n')[0]);
  // 基岩版：方块引用的贴图确实存在时不该报错
  check('基岩包检查通过（贴图都在）', checkTool.ok === true, String(checkTool.content).split('\n').slice(0, 3).join(' / '));

  // Java 工程这条线：模型引用了不存在的贴图，检查必须指出来（而不是自己崩）
  const fctx = { ...ctx, workspace: fws, project: store.get(fProject.id) };
  await toolRegistry.execute('mc_model', { kind: 'item', namespace: 'fabricdemo', name: 'gem' }, fctx);
  const javaCheck = await toolRegistry.execute('mc_check', {}, fctx);
  check('Java 工程检查能跑通且不崩', typeof javaCheck.content === 'string' && !/ENOENT/.test(javaCheck.content),
    String(javaCheck.content).split('\n')[0]);
  check('缺贴图被指出', /贴图 gem 不存在|贴图.*不存在/.test(javaCheck.content),
    (javaCheck.content.match(/✗[^\n]*/) || [''])[0]);
  // 补上贴图后这条错误应该消失
  await toolRegistry.execute('mc_texture', { path: 'src/main/resources/assets/fabricdemo/textures/item/gem.png', prompt: '绿宝石', kind: 'item', size: 16 }, fctx);
  const afterFix = await toolRegistry.execute('mc_check', {}, fctx);
  check('补上贴图后错误消失', !/贴图 gem 不存在/.test(afterFix.content), String(afterFix.content).split('\n')[0]);

  // 文件工具的边界与通配
  const globRoot = await toolRegistry.execute('glob', { pattern: '**/*.json' }, ctx);
  check('glob 能匹配子目录 json', globRoot.ok && globRoot.content.includes('BP/manifest.json'), String(globRoot.content).split('\n')[0]);
  const escape = await toolRegistry.execute('read', { path: '../../config.json' }, ctx);
  check('越界路径被拦住', escape.ok === false);
  const editMiss = await toolRegistry.execute('edit', { path: 'BP/manifest.json', old_string: '不存在的原文', new_string: 'x' }, ctx);
  check('edit 找不到原文时给出提示', editMiss.ok === false && editMiss.content.includes('找不到'));

  /* ---------- 3. 内核跑一整轮 ---------- */
  const events = [];
  const kernel = new Kernel({
    project: { ...store.get(project.id), meta: store.get(project.id).meta },
    config: config.get(),
    emit: (e) => events.push(e),
    workspace: dirs.projectWorkspace(project.id),
  });
  const result = await kernel.run('做一个红宝石块');
  check('这一轮正常结束', result.how === 'done', `how=${result.how}`);

  const types = new Set(events.map((e) => e.type));
  for (const wanted of ['user', 'started', 'say_delta', 'say', 'tool', 'tool_done', 'todos', 'run_end']) {
    check(`事件 ${wanted}`, types.has(wanted));
  }

  const ws = dirs.projectWorkspace(project.id);
  check('写入了方块 json', fs.existsSync(path.join(ws, 'BP/blocks/ruby_block.json')));
  check('画出了贴图', fs.existsSync(path.join(ws, 'RP/textures/blocks/ruby_block.png')));
  check('写了语言文件', fs.existsSync(path.join(ws, 'BP/texts/zh_CN.lang')));
  check('编译产出了 .mcaddon', fs.existsSync(path.join(ws, 'build/e2etest.mcaddon')));

  const todosEvent = events.filter((e) => e.type === 'todos').pop();
  check('待办传到界面', !!todosEvent && todosEvent.items.length === 4, todosEvent ? `${todosEvent.items.length} 项` : '');

  const buildDone = events.filter((e) => e.type === 'tool_done' && e.name === 'mc_build');
  check('执行了编译', buildDone.length > 0 && buildDone[0].ok === true);

  /* ---------- 4. 资产扫描 / 整包 ---------- */
  const assets = require(path.join(ROOT, 'electron/projects/assets'));
  const scan = assets.scan(project.id);
  check('资产扫描有贴图', scan.files.some((f) => f.group === 'texture'));
  check('资产扫描有 jar', scan.files.some((f) => f.group === 'jar'));
  const bundle = assets.bundle(store.get(project.id));
  check('整包导出', fs.existsSync(bundle.file) && bundle.size > 1000, `${bundle.size} B`);

  /* ---------- 5. 对话记录 ---------- */
  store.appendEvent(project.id, { type: 'user', text: '测试' });
  check('transcript 落盘', store.readTranscript(project.id).length > 0);

  /* ---------- 6. 纯函数：提示词协议解析 / token 估算 ---------- */
  const { parsePromptTools } = require(path.join(ROOT, 'electron/kernel/agent'));
  const parsed = parsePromptTools('我先看看。\n```tool\n{"name":"ls","arguments":{}}\n```\n看完了。');
  check('提示词协议能解析出工具调用', parsed.calls.length === 1 && parsed.calls[0].name === 'ls', JSON.stringify(parsed.calls));
  check('协议块从正文里被剥掉', !parsed.clean.includes('```tool'), JSON.stringify(parsed.clean));

  const tokens = require(path.join(ROOT, 'electron/llm/tokens'));
  const zh = tokens.estimateText('这是一句中文');
  const en = tokens.estimateText('this is it');
  check('中文 token 估算更贵', zh > en, `zh=${zh} en=${en}`);

  const versionCmp = require(path.join(ROOT, 'electron/mc/resolve'));
  check('版本比较', versionCmp.compareVersions('1.21.4', '1.21.1') > 0);
  // loom 只写两段号（1.7）在 maven 上不存在，必须是三段号
  const loom = await versionCmp.loomVersion('1.21.1');
  check('loom 版本是三段号', /^1\.7\.\d+$/.test(loom), loom);
  const loomOld = await versionCmp.loomVersion('1.14.4');
  check('老游戏版本落到老 loom 线', /^0\.5\.\d+$/.test(loomOld), loomOld);

  /* ---------- 7. 三种接口格式都能解析出同一件事 ---------- */
  const { chatStream, testProfile } = require(path.join(ROOT, 'electron/llm/client'));
  const system = '目标：基岩版 bedrock，modid：e2etest';
  const ask = [{ role: 'system', content: system }, { role: 'user', content: '做点东西' }];

  async function collect(profile) {
    const texts = [];
    const calls = [];
    let usage = null;
    for await (const evt of chatStream({ profile, messages: ask, tools: [{ name: 'ls', description: '列目录', parameters: { type: 'object', properties: {} } }], signal: AbortSignal.timeout(15000) })) {
      if (evt.type === 'text') texts.push(evt.text);
      if (evt.type === 'tool_call') calls.push(evt);
      if (evt.type === 'usage') usage = evt;
    }
    return { text: texts.join(''), calls, usage };
  }

  const openaiProfile = { id: 'm', kind: 'openai', baseURL: 'http://127.0.0.1:8799/v1', apiKey: 'k', model: 'm', maxTokens: 256, temperature: 0, reasoning: 'off' };
  const anthropicProfile = { ...openaiProfile, kind: 'anthropic' };
  const geminiProfile = { ...openaiProfile, kind: 'gemini', baseURL: 'http://127.0.0.1:8799/v1beta' };

  const openaiRun = await collect(openaiProfile);
  const anthropicRun = await collect(anthropicProfile);
  const geminiRun = await collect(geminiProfile);

  check('OpenAI 格式解析出正文与工具调用',
    openaiRun.text.includes('拆一下') && openaiRun.calls.length === 2 && openaiRun.calls[0].name === 'todo_write',
    `${openaiRun.calls.map((c) => c.name).join(',')}`);
  check('Anthropic 格式解析出同样的东西',
    anthropicRun.text.includes('拆一下') && anthropicRun.calls.map((c) => c.name).join(',') === 'todo_write,write',
    `${anthropicRun.calls.map((c) => c.name).join(',')}`);
  check('Gemini 格式解析出同样的东西',
    geminiRun.text.includes('拆一下') && geminiRun.calls.map((c) => c.name).join(',') === 'todo_write,write',
    `${geminiRun.calls.map((c) => c.name).join(',')}`);
  check('三条路拿到的工具参数一致',
    JSON.stringify(openaiRun.calls[1].arguments) === JSON.stringify(anthropicRun.calls[1].arguments)
    && JSON.stringify(openaiRun.calls[1].arguments) === JSON.stringify(geminiRun.calls[1].arguments));
  check('三种格式都报回 usage', [openaiRun, anthropicRun, geminiRun].every((r) => r.usage && r.usage.input > 0),
    `${openaiRun.usage?.input}/${anthropicRun.usage?.input}/${geminiRun.usage?.input}`);

  // 不带 stream 的网关（有些中转就这样）：走整包退路
  const whole = await collect({ ...openaiProfile, baseURL: 'http://127.0.0.1:8799/whole/chat/completions' });
  check('非流式网关也能解析', whole.text.includes('拆一下') && whole.calls.length === 2, `${whole.calls.length} 个调用`);

  const ping = await testProfile(openaiProfile);
  check('连通性测试可用', ping.ok && ping.reply.length > 0, `${ping.ms}ms`);

  /* ---------- 8. 历史版本 / 分支 ---------- */
  const snap = store.snapshot(project.id, '测试快照');
  check('能存快照', fs.existsSync(path.join(dirs.projectVersions(project.id), snap.name)));
  const versions = store.listVersions(project.id);
  check('版本列表能读回', versions.some((v) => v.name === snap.name && v.size > 0), `${versions.length} 版`);

  const marker = path.join(dirs.projectWorkspace(project.id), 'BP', 'marker.txt');
  fs.writeFileSync(marker, 'v2');
  store.restoreVersion(project.id, snap.name);
  check('恢复快照把文件改回去了', !fs.existsSync(marker));
  check('恢复前自动留了一版', store.listVersions(project.id).some((v) => v.label === '恢复前'));

  const branched = store.branch(project.id, { name: '分支测试' });
  check('分支工程建好了', branched.id !== project.id && branched.name === '分支测试');
  check('分支带走了源码', fs.existsSync(path.join(dirs.projectWorkspace(branched.id), 'BP/manifest.json')));
  check('分支出现在工程列表里', store.list().some((p) => p.id === branched.id));

  mock.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((f) => f.name).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('E2E 崩了：', err);
  process.exitCode = 2;
});
