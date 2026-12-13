'use strict';
/**
 * 镜像表测试。
 *
 *   node scripts/mirrors.js          # 只查静态配置（不联网，跟着 npm test 跑）
 *   node scripts/mirrors.js --live   # 再把每个地址真 HEAD 一遍，打延迟表
 *
 * 为什么值得单独测：镜像是「抄错一个字就整条链挂掉、但本地看不出来」的那类代码。
 * 这里锁住三件事——
 *   1. 顺序：国内镜像在前，官方地址只在最后兜底；
 *   2. 内容：Gradle 初始化脚本真的把阿里云 / BMCLAPI 塞到了仓库最前面；
 *   3. 接线：编译时确实带上了 --init-script，不是写了个没人用的模块。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-mirrors-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

async function main() {
  const config = require(path.join(ROOT, 'electron/core/config'));
  const mirrors = require(path.join(ROOT, 'electron/mc/mirrors'));

  /* ------------------------------------------------------ 1. 默认开启 */
  check('配置里镜像默认开着', config.defaults().build.mirrors === true);

  /* ------------------------------------------------------ 2. JDK 顺序 */
  const jdk = await mirrors.jdkUrls('21');
  check('JDK 第一顺位是国内镜像', /^https:\/\/mirrors\.huaweicloud\.com\/openjdk\//.test(jdk[0] || ''), jdk[0] || '(空)');
  check('JDK 最后一顺位是官方 Adoptium',
    /^https:\/\/api\.adoptium\.net\//.test(jdk[jdk.length - 1] || ''), jdk[jdk.length - 1] || '(空)');
  check('JDK 地址带着主版本号', jdk.some((u) => /openjdk-21(\.\d+)*_windows-x64_bin\.zip$/.test(u)),
    jdk.find((u) => /openjdk-21/.test(u)) || '(没挑到 21)');

  // 华为云 openjdk 从 9 才有，JDK 8 只能走 Adoptium；境外 Adoptium 在国内会卡成 0 字节，
  // 所以 8 必须由清华镜像顶在最前面。
  const jdk8 = await mirrors.jdkUrls('8');
  check('JDK 8 先问清华 Adoptium 镜像', /^https:\/\/mirrors\.tuna\.tsinghua\.edu\.cn\/Adoptium\/8\//.test(jdk8[0] || ''),
    jdk8[0] || '(空)');
  check('JDK 8 最后才是官方 Adoptium', /^https:\/\/api\.adoptium\.net\//.test(jdk8[jdk8.length - 1] || ''),
    jdk8[jdk8.length - 1] || '(空)');
  check('华为云没有 8，别硬凑', !jdk8.some((u) => /huaweicloud\.com\/openjdk\/8\//.test(u)));

  /* --------------------------------------------------- 3. Gradle 顺序 */
  const gradle = mirrors.gradleUrls('8.10.2');
  check('Gradle 先问华为云', /mirrors\.huaweicloud\.com\/gradle\/gradle-8\.10\.2-bin\.zip$/.test(gradle[0] || ''), gradle[0]);
  check('Gradle 第二问腾讯云', /mirrors\.cloud\.tencent\.com\/gradle\//.test(gradle[1] || ''), gradle[1]);
  check('Gradle 最后回官方', /^https:\/\/services\.gradle\.org\//.test(gradle[gradle.length - 1] || ''));

  /* ------------------------------------------------ 4. maven 元数据源 */
  const forge = mirrors.metadataUrls('forge');
  check('Forge 元数据先问 BMCLAPI', /^https:\/\/bmclapi2\.bangbang93\.com\//.test(forge[0] || ''), forge[0]);
  check('Forge 元数据留了原站兜底', /maven\.minecraftforge\.net/.test(forge[1] || ''));
  const neo = mirrors.metadataUrls('neoforge');
  check('NeoForge 元数据先问 BMCLAPI', /bmclapi2/.test(neo[0] || ''), neo[0]);
  const fabric = mirrors.metadataUrls('fabricLoader');
  check('Fabric 没有国内镜像，只走原站', fabric.length === 1 && /maven\.fabricmc\.net/.test(fabric[0]), fabric.join(' '));

  /* ------------------------------------------- 5. 初始化脚本的内容 */
  const script = mirrors.initScriptText();
  check('初始化脚本把阿里云塞给 pluginManagement',
    /beforeSettings/.test(script) && /pluginManagement\.repositories/.test(script));
  check('初始化脚本里有 central / google / 插件门户三个镜像',
    script.includes(mirrors.MAVEN.central) && script.includes(mirrors.MAVEN.google) && script.includes(mirrors.MAVEN.gradlePlugin));
  check('Forge / NeoForge 工程额外加 BMCLAPI', /lunarBmclapiForge/.test(script) && script.includes(mirrors.MAVEN.forge));
  check('保留官方仓库兜底（不是把原地址改写掉）',
    /addMirrors\(project\.repositories\)/.test(script) && !/repo\.url\s*=/.test(script));

  const file = mirrors.ensureInitScript();
  check('初始化脚本真的落盘了', !!file && fs.existsSync(file), file || '(没写出来)');
  const firstMtime = file ? fs.statSync(file).mtimeMs : 0;
  mirrors.ensureInitScript();
  check('内容没变就不重写文件', file ? fs.statSync(file).mtimeMs === firstMtime : false);

  /* ------------------------------- 6. 编译时真的带上了 --init-script */
  const { dirs, ensureDirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const toolchain = require(path.join(ROOT, 'electron/mc/toolchain'));
  const build = require(path.join(ROOT, 'electron/mc/build'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));

  const bin = path.join(TMP, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const argsFile = path.join(TMP, 'args.txt');
  const gradleBat = path.join(bin, 'gradle.bat');
  fs.writeFileSync(gradleBat, [
    '@echo off',
    `> "${argsFile}" echo %*`,
    'if not exist build\\libs mkdir build\\libs',
    'echo fake> build\\libs\\m-1.0.0.jar',
    'echo BUILD SUCCESSFUL',
    'exit /b 0',
  ].join('\r\n'), 'utf8');

  const realFindJava = toolchain.findJava;
  const realFindGradle = toolchain.findGradle;
  toolchain.findJava = async () => ({ path: 'java', home: path.join(TMP, 'jdk'), version: 21 });
  toolchain.findGradle = async () => ({ home: path.dirname(bin), exe: gradleBat });

  const ws = path.join(TMP, 'ws');
  fs.mkdirSync(path.join(ws, 'src/main/java'), { recursive: true });
  const logs = [];
  const built = await build.buildJava({
    dir: ws,
    target: targets.get('fabric-1.21.1'),
    onLog: (l) => logs.push(l),
  });
  const argv = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8') : '';
  check('编译带上 --init-script', /--init-script/.test(argv) && argv.includes(file), argv.slice(0, 120));
  check('编译压短了海外源超时', /connectionTimeout=15000/.test(argv) && /socketTimeout=120000/.test(argv));
  check('日志里说了依赖走国内镜像', logs.some((l) => /国内镜像/.test(l)), logs.find((l) => /国内镜像/.test(l)) || '');

  /* 关掉镜像：不该再带 init-script */
  config.patch({ build: { mirrors: false } });
  fs.rmSync(argsFile, { force: true });
  await build.buildJava({ dir: ws, target: targets.get('fabric-1.21.1') });
  const argv2 = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8') : '';
  check('关掉镜像后不再注入初始化脚本', !/--init-script/.test(argv2), argv2.slice(0, 80));
  config.patch({ build: { mirrors: true } });

  toolchain.findJava = realFindJava;
  toolchain.findGradle = realFindGradle;

  if (process.argv.includes('--live')) await live();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exit(1);
}

/** 每个地址真连一次，打一张延迟表。 */
async function live() {
  const mirrors = require(path.join(ROOT, 'electron/mc/mirrors'));
  const probes = [
    ['npm registry', `${mirrors.NPM}/-/ping`],
    ['Electron zip', `${mirrors.ELECTRON}33.4.11/SHASUMS256.txt`],
    ['JDK 目录', 'https://mirrors.huaweicloud.com/openjdk/21.0.2/'],
    ['Gradle（华为）', 'https://mirrors.huaweicloud.com/gradle/gradle-8.10.2-bin.zip'],
    ['Gradle（腾讯）', 'https://mirrors.cloud.tencent.com/gradle/gradle-8.10.2-bin.zip'],
    ['maven central（阿里）', `${mirrors.MAVEN.central}/org/jetbrains/annotations/maven-metadata.xml`],
    ['maven 插件门户（阿里）', `${mirrors.MAVEN.gradlePlugin}/org/jetbrains/kotlin/kotlin-gradle-plugin/maven-metadata.xml`],
    ['Forge maven（BMCLAPI）', `${mirrors.MAVEN.forge}/net/minecraftforge/forge/maven-metadata.xml`],
    ['NeoForge maven（BMCLAPI）', `${mirrors.MAVEN.forge}/net/neoforged/neoforge/maven-metadata.xml`],
    ['Fabric maven（原站）', 'https://maven.fabricmc.net/net/fabricmc/fabric-loader/maven-metadata.xml'],
  ];
  console.log('\n真实连通性：');
  for (const [name, url] of probes) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000), redirect: 'follow' });
      check(`可连 ${name}`, res.ok, `${res.status} ${Date.now() - t0}ms`);
    } catch (err) {
      check(`可连 ${name}`, false, `${Date.now() - t0}ms ${err.message}`);
    }
  }
}

main().catch((err) => {
  console.error('测试自己炸了：', err);
  process.exit(1);
});
