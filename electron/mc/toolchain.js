'use strict';
/**
 * 工具链管理：JDK 与 Gradle。
 *
 * 网站上编译跑在服务器沙箱里，桌面版得自己准备。这里做三件事：
 *   1. 找 —— 配置里指定的路径、JAVA_HOME、程序内置 toolchain 目录、PATH，逐个试；
 *   2. 装 —— 找不到就按需下载（JDK 走 Adoptium / 国内镜像，Gradle 走官方或镜像）；
 *   3. 报 —— 每一步都给出能看懂的话，而不是让用户在控制台里猜。
 *
 * 下载与解压都在后台线程里做（Electron 主进程用 async fs + tar.exe 解压），
 * 进度通过回调交给界面。
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const log = require('../core/logger');
const { dirs } = require('../core/paths');

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code || 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err });
    });
  });
}

/** 从 `java -version` 的输出里读主版本号（8 / 17 / 21 / 25）。 */
function parseJavaVersion(text) {
  const m = String(text).match(/version "?(\d+)\.?(\d+)?/);
  if (!m) return 0;
  const major = Number(m[1]);
  if (major === 1) return Number(m[2]) || 0; // 1.8.0_392 → 8
  return major;
}

const JAVA_CANDIDATES = () => {
  const cfgJava = require('../core/config').get().toolchain?.javaPath;
  const list = [];
  if (cfgJava) list.push(path.join(cfgJava, 'bin', 'java.exe'));
  if (process.env.JAVA_HOME) list.push(path.join(process.env.JAVA_HOME, 'bin', 'java.exe'));
  // 程序自带的 toolchain 目录
  try {
    for (const name of fs.readdirSync(dirs.toolchain())) {
      if (/jdk/i.test(name)) list.push(path.join(dirs.toolchain(), name, 'bin', 'java.exe'));
    }
  } catch { /* 目录还不存在 */ }
  list.push('java'); // PATH
  return list;
};

let javaCache = null;

/**
 * 从探测到的 JDK 里挑一个能用的。
 *
 * 先要完全对得上的版本：1.16.5 这类老工程必须用 JDK 8 编译，拿 JDK 17 去跑会因为
 * 工程里 `JavaLanguageVersion.of(8)` 找不到工具链而失败。没有正好的，再退而求其次
 * 挑「够用的里面最小的」，尽量贴近工程要求。
 */
function pickJava(found, minVersion) {
  const ok = found.filter((j) => j.version >= minVersion);
  if (!ok.length) return null;
  const exact = ok.filter((j) => j.version === minVersion);
  if (exact.length) return exact[0];
  return ok.sort((a, b) => a.version - b.version)[0];
}

/** 找到可用的 java：返回 {path, home, version}，找不到返回 null。 */
async function findJava(minVersion = 8, { fresh = false } = {}) {
  if (javaCache && !fresh && javaCache.version >= minVersion) return javaCache;
  const found = [];
  for (const candidate of JAVA_CANDIDATES()) {
    if (candidate !== 'java' && !fs.existsSync(candidate)) continue;
    const res = await run(candidate, ['-version']);
    if (!res.ok && !res.stderr) continue;
    const version = parseJavaVersion(res.stderr || res.stdout);
    if (!version) continue;
    const home = candidate === 'java' ? '' : path.dirname(path.dirname(candidate));
    found.push({ path: candidate, home, version });
  }
  const chosen = pickJava(found, minVersion);
  if (!chosen) {
    if (found.length) log.warn(`找到 JDK ${found.map((j) => j.version).join(' / ')}，但需要 ${minVersion}+`);
    return null;
  }
  javaCache = chosen;
  return chosen;
}

/* ------------------------------------------------------------------ 下载 */

/**
 * 下载到 dest，带断点续传。
 *
 * 以前这里用 `AbortSignal.timeout(600000)` 掐总时长：192MB 的 JDK 在慢速源上要十几分钟，
 * 到点就被砍断，留下一个半截 zip，用户再点一次又是从头下、再被砍——表现就是「怎么都装不上」。
 * 现在改成两种保护：
 *   1. 按「多久没收到数据」判死（默认 120s），网络慢但一直在动就不打断；
 *   2. dest 已有半截文件时用 Range 接着下，重试不再从头开始。
 */
async function download(url, dest, onProgress, opts = {}) {
  const idleMs = opts.idleMs ?? 120000;
  await fsp.mkdir(path.dirname(dest), { recursive: true });

  let have = 0;
  try {
    const st = await fsp.stat(dest);
    if (st.isFile()) have = st.size;
  } catch { have = 0; }

  const controller = new AbortController();
  let idleTimer = null;
  const arm = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      controller.abort(new Error(`下载卡住了：${Math.round(idleMs / 1000)} 秒没收到数据`));
    }, idleMs);
  };
  const disarm = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };

  arm();
  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: have > 0 ? { Range: `bytes=${have}-` } : {},
    });
  } catch (err) {
    disarm();
    throw err;
  }

  // 服务器认 Range 就接着写（206），不认就从头来（200）
  const resume = res.status === 206 && have > 0;
  if (!res.ok) {
    disarm();
    throw new Error(`下载失败 ${res.status}：${url}`);
  }
  if (!resume) have = 0;

  const chunkLen = Number(res.headers.get('content-length') || 0);
  const total = resume ? have + chunkLen : chunkLen;

  const out = fs.createWriteStream(dest, { flags: resume ? 'a' : 'w' });
  let got = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      got += value.length;
      out.write(Buffer.from(value));
      if (onProgress) onProgress({ got: have + got, total });
    }
  } finally {
    disarm();
    await new Promise((r) => out.end(r));
  }

  // 大小对不上就是没下完（服务端提前断开时不报错，只会 done），留着半截文件供下次续传
  if (total > 0) {
    const size = (await fsp.stat(dest)).size;
    if (size < total) throw new Error(`下载不完整：${size}/${total} 字节（${url}）`);
  }
  return dest;
}

/** 解压 zip：优先 tar.exe（Win10+ 自带 bsdtar，认 zip），不行再退回 PowerShell。 */
async function unzip(zipFile, destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  const tar = await run('tar', ['-xf', zipFile, '-C', destDir]);
  if (tar.ok) return true;
  log.warn('tar 解压失败，改用 PowerShell：', tar.stderr.slice(0, 200));
  const ps = await run('powershell', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
  ], { timeout: 600000 });
  if (!ps.ok) throw new Error(`解压失败：${(ps.stderr || '').slice(0, 400)}`);
  return true;
}

const mirrors = require('./mirrors');

/** Azul 的 CDN：镜像全都够不着时用，全球可达但不保证国内速度。 */
const AZUL = (release) => `https://cdn.azul.com/zulu/bin/zulu${release}.46.23-ca-jdk${release}.0.7-win_x64.zip`;

/**
 * 下载并安装一个 JDK。
 * @returns {Promise<{path:string, home:string, version:number}>}
 */
async function installJava(release, onProgress) {
  const target = path.join(dirs.toolchain(), `jdk-${release}`);
  const existing = path.join(target, 'bin', 'java.exe');
  if (fs.existsSync(existing)) {
    const res = await run(existing, ['-version']);
    return { path: existing, home: target, version: parseJavaVersion(res.stderr || res.stdout) || release };
  }
  await fsp.mkdir(dirs.toolchain(), { recursive: true });
  const zip = path.join(dirs.toolchain(), `jdk-${release}.zip`);

  let lastError = null;
  // 国内镜像排前面（华为云 openjdk 实测 100~250ms），官方 Adoptium 最后兜底
  const candidates = [...(await mirrors.jdkUrls(release)), AZUL(release)];

  for (const url of candidates) {
    try {
      log.info(`下载 JDK（${mirrors.hostOf(url)}）：`, url.slice(0, 120));
      await download(url, zip, (p) => onProgress?.({ phase: 'download', ...p }));
      onProgress?.({ phase: 'extract' });
      const tmp = path.join(dirs.toolchain(), `jdk-${release}-tmp`);
      await fsp.rm(tmp, { recursive: true, force: true });
      await unzip(zip, tmp);
      // zip 里通常是一层 jdk-21.0.x+x 目录
      const entries = await fsp.readdir(tmp, { withFileTypes: true });
      const dirEntry = entries.find((e) => e.isDirectory());
      const src = dirEntry ? path.join(tmp, dirEntry.name) : tmp;
      await fsp.rm(target, { recursive: true, force: true });
      await fsp.rename(src, target);
      await fsp.rm(tmp, { recursive: true, force: true });
      await fsp.rm(zip, { force: true });
      const javaExe = path.join(target, 'bin', 'java.exe');
      const res = await run(javaExe, ['-version']);
      const version = parseJavaVersion(res.stderr || res.stdout);
      if (!version) throw new Error('下载的 JDK 无法启动');
      javaCache = { path: javaExe, home: target, version };
      onProgress?.({ phase: 'done', version });
      return javaCache;
    } catch (err) {
      lastError = err;
      log.warn('这个源不行，换下一个：', err.message);
    }
  }
  throw new Error(`JDK ${release} 自动下载失败（可能网络受限）。可以手动装一个 JDK，然后在「设置 → 工具链」里指过去。\n${lastError?.message || ''}`);
}

async function installGradle(version = '8.10.2', onProgress) {
  const target = path.join(dirs.toolchain(), `gradle-${version}`);
  const exe = path.join(target, 'bin', 'gradle.bat');
  if (fs.existsSync(exe)) return { home: target, exe, version };
  const zip = path.join(dirs.toolchain(), `gradle-${version}.zip`);
  let lastError = null;
  // 华为云 / 腾讯云在前，官方 services.gradle.org 兜底
  for (const url of mirrors.gradleUrls(version)) {
    try {
      log.info(`下载 Gradle（${mirrors.hostOf(url)}）：`, url);
      await download(url, zip, (p) => onProgress?.({ phase: 'download', ...p }));
      onProgress?.({ phase: 'extract' });
      const tmp = path.join(dirs.toolchain(), `gradle-${version}-tmp`);
      await fsp.rm(tmp, { recursive: true, force: true });
      await unzip(zip, tmp);
      const inner = path.join(tmp, `gradle-${version}`);
      await fsp.rm(target, { recursive: true, force: true });
      await fsp.rename(fs.existsSync(inner) ? inner : tmp, target);
      await fsp.rm(tmp, { recursive: true, force: true });
      await fsp.rm(zip, { force: true });
      onProgress?.({ phase: 'done' });
      return { home: target, exe, version };
    } catch (err) {
      lastError = err;
      log.warn('Gradle 源不可用：', err.message);
    }
  }
  throw new Error(`Gradle ${version} 自动下载失败。可以手动装一个 Gradle，然后在「设置 → 工具链」里指过去。\n${lastError?.message || ''}`);
}

/** 找 Gradle：配置路径 → 内置目录 → PATH。 */
async function findGradle() {
  const cfg = require('../core/config').get().toolchain || {};
  if (cfg.gradlePath) {
    const exe = path.join(cfg.gradlePath, 'bin', 'gradle.bat');
    if (fs.existsSync(exe)) return { home: cfg.gradlePath, exe };
    if (fs.existsSync(cfg.gradlePath)) return { home: path.dirname(path.dirname(cfg.gradlePath)), exe: cfg.gradlePath };
  }
  try {
    for (const name of fs.readdirSync(dirs.toolchain())) {
      if (/^gradle-/.test(name)) {
        const exe = path.join(dirs.toolchain(), name, 'bin', 'gradle.bat');
        if (fs.existsSync(exe)) return { home: path.join(dirs.toolchain(), name), exe, version: name.replace('gradle-', '') };
      }
    }
  } catch { /* 目录不存在 */ }
  const res = await run('gradle', ['-v']);
  if (res.ok) return { home: '', exe: 'gradle', version: (res.stdout.match(/Gradle (\S+)/) || [])[1] };
  return null;
}

/** 环境自检，设置页里显示的那张表。 */
async function diagnose() {
  const cfg = require('../core/config').get();
  const java = await findJava(8, { fresh: true });
  const gradle = await findGradle();
  return {
    java: java ? { ...java } : null,
    gradle: gradle || null,
    platform: `${process.platform}-${process.arch}`,
    toolchainDir: dirs.toolchain(),
    buildOffline: !!cfg.build.offline,
  };
}

module.exports = {
  findJava, pickJava, installJava, findGradle, installGradle, diagnose, parseJavaVersion, unzip, download, run,
};
