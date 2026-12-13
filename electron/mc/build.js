'use strict';
/**
 * 编译流水线。
 *
 * Java 系（Fabric / Forge / NeoForge）：调 gradle 编译，产物从 build/libs 里挑。
 * 基岩版：不需要编译，把 BP/ + RP/ 打成一个 .mcaddon。
 *
 * 这里是「真编译检查」的落地处 —— 网站做到的事桌面版同样做到：真的跑一遍编译器，
 * 把日志原样留在工程里，失败了把第一条错误摘出来给模型看。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const log = require('../core/logger');
const { writeZipFile, collectDir } = require('../core/zip');
const toolchain = require('./toolchain');
const mirrors = require('./mirrors');
const { packIconPng } = require('./scaffold');
const { killTree } = require('../core/proc');

/** 从 gradle 日志里挑出对用户有意义的错误行。 */
function extractErrors(text) {
  const lines = String(text || '').split(/\r?\n/);
  const errors = [];
  for (const line of lines) {
    if (/^.*> Task .* FAILED/.test(line)) continue;
    if (/\berror:|\b错误:|FAILURE: Build failed|Caused by:|Could not resolve|A problem occurred/.test(line)) {
      const clean = line.trim();
      if (clean && !errors.includes(clean)) errors.push(clean);
      if (errors.length >= 12) break;
    }
  }
  return errors;
}

function javaSourceStats(dir) {
  const out = { files: 0, lines: 0, classes: [], errors: [] };
  const walk = (d) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const abs = path.join(d, item.name);
      if (item.isDirectory()) {
        if (['build', '.gradle', 'run', 'node_modules'].includes(item.name)) continue;
        walk(abs);
      } else if (item.name.endsWith('.java')) {
        out.files += 1;
        const text = fs.readFileSync(abs, 'utf8');
        out.lines += text.split('\n').length;
        out.classes.push(path.relative(dir, abs));
        if (!/^\s*package\s+[\w.]+\s*;/m.test(text)) out.errors.push(`${path.relative(dir, abs)}: 少了 package 声明`);
        const open = (text.match(/\{/g) || []).length;
        const close = (text.match(/\}/g) || []).length;
        if (open !== close) out.errors.push(`${path.relative(dir, abs)}: 大括号不配对（{ ${open} 个 / } ${close} 个）`);
      }
    }
  };
  walk(dir);
  return out;
}

/** 基岩版：打包 .mcaddon */
async function buildBedrock({ dir, meta, onLog }) {
  const bp = path.join(dir, 'BP');
  const rp = path.join(dir, 'RP');
  if (!fs.existsSync(bp)) throw new Error('BP/ 目录不存在，这个工程还不是基岩版附加包');
  const outDir = path.join(dir, 'build');
  fs.mkdirSync(outDir, { recursive: true });
  onLog?.('正在打包基岩版附加包…');
  const entries = [];
  // 清单里引用 pack_icon.png，缺了游戏里会空一块，补上
  for (const pack of ['BP', 'RP']) {
    const icon = path.join(dir, pack, 'pack_icon.png');
    if (!fs.existsSync(icon)) fs.writeFileSync(icon, packIconPng(64));
  }
  entries.push(...collectDir(dir, { skip: ['build', '.git', '.gradle'], }));
  const out = path.join(outDir, `${meta.modid || 'addon'}.mcaddon`);
  writeZipFile(out, entries.filter((e) => e.name.startsWith('BP/') || e.name.startsWith('RP/')));
  const size = fs.statSync(out).size;
  onLog?.(`打好了：${path.basename(out)}（${(size / 1024).toFixed(1)} KB）`);
  return { ok: true, kind: 'mcaddon', artifact: out, size, log: '' };
}

/**
 * Java 系编译。
 * @param {object} opts
 * @param {string} opts.dir        工程目录
 * @param {object} opts.target     target 条目（用来决定 java 版本）
 * @param {boolean} [opts.offline] 离线模式
 * @param {function} [opts.onLog]  每行日志回调
 * @param {function} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 */
async function buildJava({ dir, target, offline, onLog, onProgress, signal }) {
  const cfg = require('../core/config').get();
  const stat = javaSourceStats(dir);
  onLog?.(`工程里有 ${stat.files} 个 Java 文件、${stat.lines} 行代码。`);
  for (const err of stat.errors.slice(0, 5)) onLog?.(`⚠ ${err}`);

  const needed = target?.java || 17;
  let java = await toolchain.findJava(needed);
  if (!java) {
    const cfgTool = cfg.toolchain || {};
    if (cfgTool.autoDownloadJdk === false) {
      throw new Error(`没有找到 JDK ${needed}+。可以在「设置 → 工具链」里指定 java.exe，或打开自动下载。`);
    }
    onLog?.(`没有找到 JDK ${needed}+，开始自动下载（一次性，约 200 MB）…`);
    java = await toolchain.installJava(needed, (p) => onProgress?.({ ...p, kind: 'jdk' }));
    onLog?.(`JDK ${java.version} 就绪：${java.home}`);
  } else if (java.version < needed) {
    throw new Error(`当前 JDK 是 ${java.version}，这个版本的游戏需要 ${needed}+`);
  }

  let gradle = await toolchain.findGradle();
  if (!gradle) {
    if (cfg.toolchain?.autoDownloadJdk === false) {
      throw new Error('没有找到 Gradle。可以在「设置 → 工具链」里指定 gradle.bat，或打开自动下载。');
    }
    const version = cfg.toolchain?.gradleVersion || '8.10.2';
    onLog?.(`没有找到 Gradle，开始自动下载 ${version}…`);
    gradle = await toolchain.installGradle(version, (p) => onProgress?.({ ...p, kind: 'gradle' }));
    onLog?.(`Gradle 就绪：${gradle.home || '系统 PATH'}`);
  } else {
    onLog?.(`使用 Gradle：${gradle.exe}`);
  }

  // 老工程的 fabric-loom 版本可能写成两段号（maven 上不存在，必然解析失败），编译前修掉
  const pinFix = await require('./resolve').repairLoomPin(dir);
  if (pinFix) onLog?.(pinFix);

  // Windows 上 gradle 是 .bat，必须经 cmd 启动；其它平台直接执行脚本。
  // 注意参数顺序：任务名放最后，选项在前，--offline 在最前。
  const args = ['--no-daemon', '--console=plain', 'build'];
  // 国内镜像：初始化脚本让工程里的仓库先问阿里云 / BMCLAPI，原始仓库留着兜底
  const initScript = mirrors.ensureInitScript();
  if (initScript) {
    args.push('--init-script', initScript);
    onLog?.(`依赖走国内镜像（${mirrors.MAVEN.central}），原始仓库保留兜底`);
  }
  // 海外源卡住时别让一条请求挂两分钟
  args.push('-Dorg.gradle.internal.http.connectionTimeout=15000', '-Dorg.gradle.internal.http.socketTimeout=120000');
  if (offline) args.unshift('--offline');
  const isWin = process.platform === 'win32';
  const command = isWin ? 'cmd' : gradle.exe;
  const spawnArgs = isWin ? ['/c', gradle.exe, ...args] : args;

  const timeoutMs = (cfg.build?.timeoutSeconds || 900) * 1000;
  const started = Date.now();
  let output = '';

  const result = await new Promise((resolve) => {
    const child = spawn(command, spawnArgs, {
      cwd: dir,
      env: {
        ...process.env,
        JAVA_HOME: java.home || process.env.JAVA_HOME || '',
        PATH: `${path.join(java.home || '', 'bin')}${path.delimiter}${process.env.PATH || ''}`,
        GRADLE_OPTS: '-Dfile.encoding=UTF-8',
        TERM: 'dumb',
        NO_COLOR: '1',
      },
      windowsHide: true,
    });

    let timer = null;
    const kill = () => killTree(child, { forceAfterMs: 3000 });
    timer = setTimeout(() => { output += '\n[超时] 编译超过设定时间，已终止。\n'; kill(); }, timeoutMs);
    const onAbort = () => { output += '\n[已取消]\n'; kill(); };
    signal?.addEventListener('abort', onAbort, { once: true });

    const pump = (stream) => {
      let buf = '';
      stream.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        output += text;
        buf += text;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (line.trim()) onLog?.(line);
        }
      });
      stream.on('end', () => {
        if (buf.trim()) onLog?.(buf.trim());
      });
    };
    pump(child.stdout);
    pump(child.stderr);

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code: -1, error: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code });
    });
  });

  const duration = Date.now() - started;
  const libs = path.join(dir, 'build', 'libs');
  let jar = '';
  if (fs.existsSync(libs)) {
    const jars = fs.readdirSync(libs).filter((n) => n.endsWith('.jar') && !/-sources|-javadoc|-dev/.test(n));
    if (jars.length) {
      jars.sort((a, b) => fs.statSync(path.join(libs, b)).mtimeMs - fs.statSync(path.join(libs, a)).mtimeMs);
      jar = path.join(libs, jars[0]);
    }
  }
  const ok = result.code === 0 && !!jar;
  const errors = extractErrors(output);
  if (result.code === 0 && !jar) {
    errors.push('编译退出码是 0，但 build/libs 里没有 jar —— 检查一下 archivesName 或 shadowJar 配置。');
  }
  log.info(`编译结束 code=${result.code} jar=${jar} 用时${duration}ms`);

  return {
    ok,
    kind: 'jar',
    artifact: jar,
    code: result.code,
    duration,
    errors,
    log: output.slice(-40000),
    javaVersion: java.version,
  };
}

async function build({ dir, target, meta, onLog, onProgress, signal }) {
  const offline = !!require('../core/config').get().build?.offline;
  if (target?.loader === 'bedrock') return buildBedrock({ dir, meta: { ...target, ...(meta || {}) }, onLog });
  return buildJava({ dir, target, offline, onLog, onProgress, signal });
}

module.exports = { build, buildJava, buildBedrock, extractErrors, javaSourceStats };
