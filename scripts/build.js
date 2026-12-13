'use strict';
/**
 * 编译流水线测试（不需要真 JDK / Gradle）。
 *
 *   node scripts/build.js
 *
 * 做法：把 toolchain 的「找 Java / 找 Gradle」换成假的，塞一个假的 gradlew.bat，
 * 让它按剧本产出 jar、报错、或者干脆不产出。这样 build.js 里真正容易错的东西
 * —— 产物挑选、错误行提取、退出码 0 但没 jar、超时、取消 —— 就都能验了。
 *
 * 真编译要下 JDK 和依赖，那是用户第一次点「编译」时的事，不适合放进测试。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-build-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

/** 造一个假的 gradle.bat：按 FAKE_SCENARIO 走不同剧本。 */
function fakeGradle() {
  const file = path.join(TMP, 'bin', 'gradle.bat');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    '@echo off',
    'if "%FAKE_SCENARIO%"=="fail" (',
    '  echo >&2 error: cannot find symbol',
    '  echo >&2   symbol:   class Registry',
    '  echo FAILURE: Build failed with an exception.',
    '  exit /b 1',
    ')',
    'if "%FAKE_SCENARIO%"=="nojar" (',
    '  echo BUILD SUCCESSFUL in 1s',
    '  exit /b 0',
    ')',
    'if "%FAKE_SCENARIO%"=="slow" (',
    '  ping -n 9 127.0.0.1 >nul',
    ')',
    'if not exist build mkdir build',
    'if not exist build\\libs mkdir build\\libs',
    // 先写一个 -sources 的干扰产物，再写真正的 jar（mtime 更晚，应该被选中）
    'echo fake> build\\libs\\demo-1.0.0-sources.jar',
    'echo fake> build\\libs\\demo-1.0.0-dev.jar',
    'echo fake> build\\libs\\demo-1.0.0.jar',
    'echo > Task :build',
    'echo BUILD SUCCESSFUL in 2s',
    'exit /b 0',
  ].join('\r\n'), 'utf8');
  return { home: path.dirname(path.dirname(file)), exe: file };
}

async function main() {
  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const config = require(path.join(ROOT, 'electron/core/config'));
  config.patch({ build: { timeoutSeconds: 120, offline: true }, toolchain: { autoDownloadJdk: false } });

  const toolchain = require(path.join(ROOT, 'electron/mc/toolchain'));
  const build = require(path.join(ROOT, 'electron/mc/build'));
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const scaffold = require(path.join(ROOT, 'electron/mc/scaffold'));

  // 换掉探测：不碰真 JDK / Gradle
  const gradle = fakeGradle();
  const realFindJava = toolchain.findJava;
  const realFindGradle = toolchain.findGradle;
  toolchain.findJava = async () => ({ path: 'java', home: path.join(TMP, 'jdk'), version: 21 });
  toolchain.findGradle = async () => gradle;

  /* ---------------------------------------------------------- 纯函数 */
  const errors = build.extractErrors([
    '> Task :compileJava FAILED',
    'C:/x/Foo.java:12: error: cannot find symbol',
    '  symbol:   class Registry',
    'FAILURE: Build failed with an exception.',
    'A problem occurred configuring project.',
    '',
  ].join('\n'));
  check('错误行提取到关键几行', errors.some((e) => /cannot find symbol/.test(e)) && errors.some((e) => /FAILURE/.test(e)),
    `${errors.length} 行`);
  check('错误行提取跳过 Task 行', !errors.some((e) => e.startsWith('> Task')));

  const stats = build.javaSourceStats(path.join(TMP, 'empty-src'));
  check('空目录统计不炸', stats.files === 0 && stats.lines === 0);

  /* ---------------------------------------------------------- 正常编译 */
  const project = store.create({ name: '编译测试', target: targets.get('fabric-1.21.1'), modid: 'buildtest' });
  const ws = dirs.projectWorkspace(project.id);
  await scaffold.scaffold({ dir: ws, target: targets.get('fabric-1.21.1'), modid: 'buildtest', name: '编译测试', packageName: 'com.example.buildtest' });

  const logs = [];
  let built = await build.buildJava({
    dir: ws,
    target: targets.get('fabric-1.21.1'),
    offline: true,
    onLog: (l) => logs.push(l),
  });
  check('编译成功', built.ok === true, `code=${built.code}`);
  check('挑中真正的 jar（不是 -sources / -dev）',
    path.basename(built.artifact) === 'demo-1.0.0.jar', path.basename(built.artifact || ''));
  check('编译日志一行行回调上来', logs.some((l) => /BUILD SUCCESSFUL/.test(l)), `${logs.length} 行`);
  check('日志被完整留在结果里', /BUILD SUCCESSFUL/.test(built.log || ''));
  check('编译结果带 java 版本', built.javaVersion === 21, String(built.javaVersion));

  /* ---------------------------------------------------------- 编译失败 */
  process.env.FAKE_SCENARIO = 'fail';
  built = await build.buildJava({ dir: ws, target: targets.get('fabric-1.21.1'), offline: true });
  check('编译失败时 ok=false', built.ok === false && built.code === 1, `code=${built.code}`);
  check('失败时把错误摘要提出来', built.errors.some((e) => /cannot find symbol/.test(e)),
    built.errors.slice(0, 2).join(' / '));

  /* ---------------------------------------------------------- 退出码 0 但没有 jar */
  process.env.FAKE_SCENARIO = 'nojar';
  fs.rmSync(path.join(ws, 'build'), { recursive: true, force: true });
  built = await build.buildJava({ dir: ws, target: targets.get('fabric-1.21.1'), offline: true });
  check('退出码 0 但没产物要当失败', built.ok === false, `code=${built.code}`);
  check('并给出「build/libs 里没有 jar」的提示',
    built.errors.some((e) => /build\/libs 里没有 jar/.test(e)), built.errors.join(' / '));

  /* ---------------------------------------------------------- 超时 */
  process.env.FAKE_SCENARIO = 'slow';
  config.patch({ build: { timeoutSeconds: 1, offline: true } });
  fs.rmSync(path.join(ws, 'build'), { recursive: true, force: true });
  const slowStart = Date.now();
  built = await build.buildJava({ dir: ws, target: targets.get('fabric-1.21.1'), offline: true });
  const slowMs = Date.now() - slowStart;
  check('超时会终止并判失败', built.ok === false && slowMs < 15000, `${slowMs}ms`);
  check('日志里留下了超时说明', /超时/.test(built.log || ''), String(built.log).slice(-40).replace(/\n/g, ' '));

  /* ---------------------------------------------------------- 取消 */
  config.patch({ build: { timeoutSeconds: 120, offline: true } });
  const controller = new AbortController();
  fs.rmSync(path.join(ws, 'build'), { recursive: true, force: true });
  const pending = build.buildJava({ dir: ws, target: targets.get('fabric-1.21.1'), offline: true, signal: controller.signal });
  setTimeout(() => controller.abort(), 300);
  const cancelled = await pending;
  check('取消后编译判失败', cancelled.ok === false, `code=${cancelled.code}`);
  check('日志里留下了取消说明', /取消/.test(cancelled.log || ''));

  /* ---------------------------------------------------------- 基岩版打包 */
  delete process.env.FAKE_SCENARIO;
  const bpProject = store.create({ name: '基岩打包', target: targets.BEDROCK, modid: 'bedrockpkg' });
  const bpWs = dirs.projectWorkspace(bpProject.id);
  await scaffold.scaffold({ dir: bpWs, target: targets.BEDROCK, modid: 'bedrockpkg', name: '基岩打包' });
  fs.mkdirSync(path.join(bpWs, 'BP/blocks'), { recursive: true });
  fs.mkdirSync(path.join(bpWs, 'RP/textures/blocks'), { recursive: true });
  fs.writeFileSync(path.join(bpWs, 'BP/blocks/ruby.json'), '{"minecraft:block":{}}');
  fs.writeFileSync(path.join(bpWs, 'RP/textures/blocks/ruby.png'), 'fake png');

  const bpLog = [];
  const packed = await build.buildBedrock({
    dir: bpWs, meta: { modid: 'bedrockpkg' }, onLog: (l) => bpLog.push(l),
  });
  check('基岩版打出 .mcaddon', packed.ok && packed.artifact.endsWith('.mcaddon'), path.basename(packed.artifact || ''));
  check('.mcaddon 有体积', packed.size > 200, `${packed.size} B`);
  check('自动补了 pack_icon.png',
    fs.existsSync(path.join(bpWs, 'BP/pack_icon.png')) && fs.existsSync(path.join(bpWs, 'RP/pack_icon.png')));
  check('打包日志往上传了', bpLog.length >= 2, bpLog.join(' / '));

  // zip 里文件名的明文就在字节里，直接扫一遍即可（不用解压）
  const zipBytes = fs.readFileSync(packed.artifact).toString('latin1');
  check('.mcaddon 里只有 BP/ 与 RP/ 的内容',
    zipBytes.includes('BP/blocks/ruby.json') && zipBytes.includes('RP/textures/blocks/ruby.png')
    && !zipBytes.includes('src/main/java') && !zipBytes.includes('build/'),
    `含 BP/RP：${zipBytes.includes('BP/manifest.json')}`);

  /* ---------------------------------------------------------- mc_build 工具层 */
  const tools = require(path.join(ROOT, 'electron/tools'));
  const events = [];
  const ctx = {
    workspace: ws,
    project: store.get(project.id),
    config: config.get(),
    signal: null,
    emit: (e) => events.push(e),
  };
  fs.rmSync(path.join(ws, 'build'), { recursive: true, force: true });
  const toolOk = await tools.execute('mc_build', {}, ctx);
  check('mc_build 走通并报告产物', toolOk.ok === true && /demo-1\.0\.0\.jar/.test(toolOk.content),
    String(toolOk.content).split('\n')[0]);
  check('mc_build 往界面推了编译日志', events.some((e) => e.type === 'build_log'), `${events.length} 个事件`);

  process.env.FAKE_SCENARIO = 'fail';
  const toolFail = await tools.execute('mc_build', {}, ctx);
  check('mc_build 失败时把错误交给模型', toolFail.ok === false && /cannot find symbol/.test(toolFail.content),
    String(toolFail.content).split('\n').slice(0, 2).join(' / '));
  delete process.env.FAKE_SCENARIO;

  /* ---------------------------------------------------- 下载：续传与超时 */
  // 192MB 的 JDK 在慢速源上要十几分钟，按总时长掐会留下半截 zip，用户表现为「怎么都装不上」。
  const http = require('node:http');
  const payload = Buffer.alloc(200000, 0x41);
  const serve = (handler) => new Promise((done) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => done(server));
  });
  const dlDir = path.join(TMP, 'dl');
  fs.mkdirSync(dlDir, { recursive: true });

  // 1) 服务器认 Range：本地已有 80KB，应该只要剩下的 120KB
  let sawRange = '';
  const s1 = await serve((req, res) => {
    sawRange = String(req.headers.range || '');
    const start = Number((/bytes=(\d+)-/.exec(sawRange) || [])[1] || 0);
    res.writeHead(start ? 206 : 200, {
      'Content-Length': payload.length - start,
      'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
    });
    res.end(payload.subarray(start));
  });
  const dest1 = path.join(dlDir, 'resume.zip');
  fs.writeFileSync(dest1, payload.subarray(0, 80000));
  await toolchain.download(`http://127.0.0.1:${s1.address().port}/x.zip`, dest1);
  s1.close();
  check('半截文件用 Range 续传，不从头下', sawRange === 'bytes=80000-' && fs.statSync(dest1).size === payload.length,
    `Range=${sawRange || '(没发)'} 大小=${fs.statSync(dest1).size}`);

  // 2) 服务器不认 Range（回 200 全量）：要整份覆盖，不能把新数据接在半截后面
  const s2 = await serve((req, res) => {
    res.writeHead(200, { 'Content-Length': payload.length });
    res.end(payload);
  });
  const dest2 = path.join(dlDir, 'restart.zip');
  fs.writeFileSync(dest2, Buffer.alloc(80000, 0x42));
  await toolchain.download(`http://127.0.0.1:${s2.address().port}/x.zip`, dest2);
  s2.close();
  check('服务器不认 Range 时整份覆盖', fs.statSync(dest2).size === payload.length,
    `大小=${fs.statSync(dest2).size}`);

  // 3) 连接卡住：只发 10 字节就不动了，应该按「空闲」判死而不是傻等，半截文件留着下次续传
  const s3 = await serve((req, res) => {
    res.writeHead(200, { 'Content-Length': payload.length });
    res.write(payload.subarray(0, 10));
  });
  const dest3 = path.join(dlDir, 'stall.zip');
  const t0 = Date.now();
  let stallErr = '';
  try {
    await toolchain.download(`http://127.0.0.1:${s3.address().port}/x.zip`, dest3, null, { idleMs: 400 });
  } catch (err) {
    stallErr = err.message;
  }
  s3.close();
  const waited = Date.now() - t0;
  check('连接卡住时按空闲超时断开', /卡住|abort|aborted/i.test(stallErr) && waited < 5000,
    `${waited}ms / ${stallErr.slice(0, 60)}`);
  check('卡断后保留半截文件供下次续传', fs.existsSync(dest3) && fs.statSync(dest3).size === 10,
    `大小=${fs.existsSync(dest3) ? fs.statSync(dest3).size : '(没了)'}`);

  /* ------------------------------------------------------- 选哪个 JDK */
  // 装了 8/17/21/25 之后，1.16.5 的工程必须拿到 8 而不是「第一个够用的 17」，
  // 否则工程里 JavaLanguageVersion.of(8) 找不到工具链，编译直接失败。
  const many = [
    { path: 'a', version: 17 }, { path: 'b', version: 21 },
    { path: 'c', version: 8 }, { path: 'd', version: 25 },
  ];
  check('要 8 就挑 JDK 8，不拿 17 凑', toolchain.pickJava(many, 8)?.version === 8,
    `挑到 ${toolchain.pickJava(many, 8)?.version}`);
  check('要 21 就挑 JDK 21', toolchain.pickJava(many, 21)?.version === 21);
  check('没有正好的就挑最小的够用版', toolchain.pickJava([{ path: 'a', version: 17 }, { path: 'b', version: 25 }], 21)?.version === 25);
  check('一个都不够就返回 null', toolchain.pickJava([{ path: 'a', version: 8 }], 21) === null);

  /* ---------------------------------------------------------- 还原 */
  toolchain.findJava = realFindJava;
  toolchain.findGradle = realFindGradle;

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((x) => `${x.name}${x.extra ? `（${x.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('编译流水线测试崩了：', err);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exitCode = 2;
});
