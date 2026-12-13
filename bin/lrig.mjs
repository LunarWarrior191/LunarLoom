#!/usr/bin/env node
/**
 * 月梭 LunarLoom 的命令行入口。
 *
 *   lrig                 打开图形界面
 *   lunar rig            同上（带子命令的写法）
 *
 *   lrig doctor          体检：Java / Gradle / 数据目录 / 日志，一条条说清楚
 *   lrig paths           打印所有数据目录（带 --json 给脚本用）
 *   lrig selftest        跑打包版的自检（等价于 LunarLoom.exe --self-test）
 *   lrig version         版本信息
 *
 * 这个脚本只用 node 内建模块：不 require electron，所以没装依赖也能跑。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const C = process.stdout.isTTY && !process.env.NO_COLOR
  ? { dim: '\x1b[2m', b: '\x1b[1m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', off: '\x1b[0m' }
  : { dim: '', b: '', g: '', y: '', r: '', off: '' };

const ok = (m) => `${C.g}✓${C.off} ${m}`;
const bad = (m) => `${C.r}✗${C.off} ${m}`;
const warn = (m) => `${C.y}!${C.off} ${m}`;

/** 数据目录：和 App 同一套规则（不依赖 electron）。 */
function dataDir() {
  if (process.env.LUNAR_DATA_DIR || process.env.AUTOMODS_DATA_DIR) {
    return path.resolve(process.env.LUNAR_DATA_DIR || process.env.AUTOMODS_DATA_DIR);
  }
  const base = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  return path.join(base, pkg.productName || 'LunarLoom');
}

function paths() {
  const root = dataDir();
  return {
    root,
    config: path.join(root, 'config.json'),
    projects: path.join(root, 'projects'),
    toolchain: path.join(root, 'toolchain'),
    cache: path.join(root, 'cache'),
    logs: path.join(root, 'logs'),
  };
}

/** 打包版 exe 在哪（dist/LunarLoom-win32-x64/LunarLoom.exe）。 */
function packagedExe() {
  const dir = path.join(ROOT, 'dist', `${pkg.productName}-win32-x64`);
  const exe = path.join(dir, `${pkg.productName}.exe`);
  return fs.existsSync(exe) ? exe : '';
}

function runVersion(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n')[0];
}

function cmdVersion() {
  console.log(`${C.b}月梭 LunarLoom${C.off} ${pkg.version}`);
  console.log(`${C.dim}LUNAR AI Minecraft Mod Harness${C.off}`);
  console.log(`包名 / 仓库：${pkg.name}`);
  console.log(`node ${process.versions.node} · ${process.platform}-${process.arch}`);
  const exe = packagedExe();
  console.log(`打包版：${exe || '（还没打包，源码运行）'}`);
}

function cmdPaths(asJson) {
  const p = paths();
  if (asJson) {
    console.log(JSON.stringify(p, null, 2));
    return;
  }
  for (const [k, v] of Object.entries(p)) {
    console.log(`${k.padEnd(9)} ${v}${fs.existsSync(v) ? '' : C.dim + '（还没建）' + C.off}`);
  }
}

function cmdDoctor() {
  const p = paths();
  console.log(`${C.b}月梭 LunarLoom 体检${C.off}\n`);

  const javaHome = process.env.JAVA_HOME;
  const java = javaHome ? path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  const javaVer = runVersion(java, ['-version']);
  if (javaVer) console.log(ok(`Java：${javaVer}`));
  else console.log(bad('Java：没找到。去「设置 → 工具链」下载 JDK 21，或者把 JAVA_HOME 指过去。'));

  const gradle = runVersion(process.platform === 'win32' ? 'gradle.bat' : 'gradle', ['--version']);
  if (gradle) console.log(ok(`Gradle：${gradle}`));
  else if (fs.existsSync(path.join(p.toolchain, 'gradle'))) console.log(ok(`Gradle：用工具链目录里的那份（${p.toolchain}）`));
  else console.log(warn('Gradle：没装。第一次编译 Java 版时会自动下载（要联网）。'));

  if (fs.existsSync(p.config)) {
    let cfg = null;
    try { cfg = JSON.parse(fs.readFileSync(p.config, 'utf8')); } catch { /* 后面按坏文件报 */ }
    if (!cfg) {
      console.log(bad(`配置：${p.config} 读不出来（不是合法 JSON）`));
    } else {
      const llm = cfg.llm || {};
      const active = (llm.profiles || []).find((x) => x.id === llm.activeProfileId) || (llm.profiles || [])[0];
      if (active && (active.apiKey || active.hasKey)) console.log(ok(`模型：${active.name || active.model}（${active.kind}）`));
      else console.log(bad('模型：还没配 API key。打开程序 → 设置 → 模型。'));
      console.log(`联网搜索：${cfg.web?.enabled ? ok('开了') : C.dim + '没开（可选）' + C.off}`);
      console.log(`生图接口：${cfg.image?.enabled ? ok('开了') : C.dim + '没开（用本地像素算法）' + C.off}`);
    }
  } else {
    console.log(warn(`配置：${p.config} 还不存在（第一次启动会创建）`));
  }

  const projects = fs.existsSync(p.projects) ? fs.readdirSync(p.projects).filter((n) => fs.statSync(path.join(p.projects, n)).isDirectory()).length : 0;
  console.log(ok(`工程：${projects} 个（${p.projects}）`));
  console.log(ok(`日志：${path.join(p.logs, 'app.log')}`));

  const exe = packagedExe();
  console.log(exe ? ok(`打包版：${exe}`) : warn('打包版：还没打包（npm run pack）'));
  console.log(`\n${C.dim}有 ✗ 就按上面的提示补；补完再跑一次 lrig doctor。${C.off}`);
}

function cmdStart(argv) {
  const exe = packagedExe();
  const passThrough = argv.filter((a) => a !== 'start');
  if (exe) {
    const child = spawn(exe, passThrough, { stdio: 'inherit', detached: true });
    child.unref();
    console.log(ok(`已启动 ${exe}`));
    return;
  }
  // 源码目录：用项目里的 electron
  const electronBin = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  if (!fs.existsSync(electronBin)) {
    console.error(bad('没找到 electron。先在源码目录跑一次 npm install，或者用打包版。'));
    process.exitCode = 1;
    return;
  }
  const child = spawn(electronBin, [ROOT, ...passThrough], { stdio: 'inherit', detached: true });
  child.unref();
  console.log(ok('已用源码模式启动'));
}

function cmdSelftest(extraArgs = []) {
  const exe = packagedExe();
  if (!exe) {
    console.error(bad('还没有打包版。先 npm run pack，或者开发时直接用 npm run preview。'));
    process.exitCode = 1;
    return;
  }
  const report = path.join(paths().root, 'ui-selftest.json');
  const startedAt = Date.now();
  console.log(`跑自检：${exe} --self-test ${extraArgs.join(' ')}`.trim());
  const r = spawnSync(exe, ['--self-test', ...extraArgs], { encoding: 'utf8', timeout: 180000, windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (out) console.log(out);

  // 报告必须是这一次跑出来的：上一次的旧报告不能说成「这次通过」
  const fresh = fs.existsSync(report) && fs.statSync(report).mtimeMs >= startedAt - 1000;
  if (fresh) {
    try {
      const data = JSON.parse(fs.readFileSync(report, 'utf8'));
      const checks = data.results || data.checks || [];
      const failed = checks.filter((c) => !c.ok);
      if (!failed.length && data.ok !== false) console.log(ok(`自检通过（${checks.length} 项）`));
      else {
        console.log(bad(`自检有 ${failed.length || '?'} 项没过：`));
        for (const f of failed) console.log(`  · ${f.name}${f.value || f.detail ? ` — ${f.value || f.detail}` : ''}`);
        process.exitCode = 1;
      }
    } catch {
      console.log(warn(`自检结果读不出来：${report}`));
      process.exitCode = 1;
    }
  } else {
    // 最常见的原因：Electron 起不来（例如沙盒/杀软拦了），报告根本没写
    const code = r.status === null ? '超时' : r.status;
    console.log(bad(`没写出自检结果（进程退出码 ${code}）。日志：${path.join(paths().logs, 'app.log')}`));
    console.log(`  ${C.dim}想跳过 Chromium 沙盒排查环境问题，可以加参数：lrig selftest --no-sandbox${C.off}`);
    process.exitCode = 1;
  }
}

function usage() {
  console.log(`${C.b}月梭 LunarLoom${C.off} — LUNAR AI Minecraft Mod Harness

用法：
  lrig [start]          打开图形界面
  lunar rig [start]     同上（子命令写法）
  lrig doctor           体检 Java / Gradle / 配置 / 目录
  lrig paths [--json]   打印数据目录
  lrig selftest [--no-sandbox]  跑打包版自检（附带参数会传给 exe）
  lrig version          版本信息
  lrig help             这一页
`);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case undefined:
    case 'start':
    case 'open':
      cmdStart(rest);
      return;
    case 'doctor':
    case 'check':
      cmdDoctor();
      return;
    case 'paths':
    case 'dir':
      cmdPaths(rest.includes('--json'));
      return;
    case 'selftest':
    case 'self-test':
      cmdSelftest(rest);
      return;
    case 'version':
    case '-v':
    case '--version':
      cmdVersion();
      return;
    case 'help':
    case '-h':
    case '--help':
      usage();
      return;
    default:
      console.error(bad(`不认识的命令：${cmd}`));
      usage();
      process.exitCode = 2;
  }
}

main(process.argv.slice(2));
