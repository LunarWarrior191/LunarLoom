/**
 * 把当前项目发布到 GitHub（建仓 + 推一次提交 + 传 Release 资产）。
 *
 *   node scripts/publish-github.mjs --repo owner/LunarLoom --dry-run
 *   node scripts/publish-github.mjs --repo owner/LunarLoom --visibility public \
 *        --tag v1.0.0 --asset dist/../Desktop/LunarLoom-1.0.0-win32-x64.zip
 *
 * 为什么不走 git 命令：这台机器上没装 git，而 GitHub 的 Git Data API 能一次把整棵树
 * 做成一个提交（文本文件直接内联，二进制先转 blob），不需要本地仓库、不需要凭据助手。
 *
 * token 从哪来（按优先级）：
 *   --token-file <路径>  →  环境变量 GH_TOKEN / GITHUB_TOKEN  →  %USERPROFILE%\.gh-token
 * token 只用来发请求，任何情况下都不打印；出错信息里也会把它抹掉。
 *
 * 排除清单和打包时一致：node_modules、dist、缓存、测试产物都不上传。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const API = 'https://api.github.com';
const UPLOADS = 'https://uploads.github.com';

/** 不上传的目录/文件（和 scripts/pack.mjs 的忽略清单保持一致）。 */
const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', '.electron-cache', '.npm-cache', '.out',
  '_analysis', '.e2e-data', '.ui-test', '.probe-electron', '.run-test', 'build', 'out',
]);
const SKIP_FILES = new Set(['ui-smoke.out', 'run.out', 'run.err', '_probe.txt']);
const BINARY_EXT = new Set(['.png', '.ico', '.jpg', '.jpeg', '.gif', '.zip', '.jar', '.dll', '.exe', '.bbmodel']);

/* ------------------------------------------------------------------ 参数 */

function parseArgs(argv) {
  const out = { root: ROOT, branch: 'main', tag: '', asset: '', dryRun: false, create: true, message: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--repo') out.repo = next();
    else if (a === '--visibility') out.visibility = next();
    else if (a === '--tag') out.tag = next();
    else if (a === '--asset') out.asset = next();
    else if (a === '--branch') out.branch = next();
    else if (a === '--message') out.message = next();
    else if (a === '--notes') out.notes = next();
    else if (a === '--token-file') out.tokenFile = next();
    else if (a === '--root') out.root = path.resolve(next());
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-create') out.create = false;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`不认识的参数：${a}`);
  }
  return out;
}

const USAGE = `用法：
  node scripts/publish-github.mjs --repo <owner/仓库名> [选项]

选项：
  --visibility public|private   建仓时的可见性（默认 public）
  --tag v1.0.0                  建 Release 并挂上 --asset 指定的文件
  --asset <文件>                要上传的发布包（比如那个 110MB 的 zip）
  --branch main                 目标分支名（默认 main）
  --message "提交说明"          默认「发布 <版本>」
  --notes "更新说明"            Release 正文
  --token-file <路径>           读 token 的文件（默认 %USERPROFILE%\\.gh-token）
  --root <目录>                 要发布的目录（默认本仓库根）
  --dry-run                     只清点文件，不发任何请求
  --no-create                   仓库必须已存在，不自动创建`;

/* ------------------------------------------------------------- token */

function mask(text) {
  return String(text).replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, 'gh***').replace(/github_pat_[A-Za-z0-9_]{10,}/g, 'github_pat_***');
}

function loadToken(opts) {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (opts.tokenFile) {
    const p = path.resolve(opts.tokenFile);
    if (!fs.existsSync(p)) throw new Error(`找不到 token 文件：${p}`);
    return fs.readFileSync(p, 'utf8').trim();
  }
  if (fromEnv) return fromEnv.trim();
  const dflt = path.join(os.homedir(), '.gh-token');
  if (fs.existsSync(dflt)) return fs.readFileSync(dflt, 'utf8').trim();
  throw new Error(`没有 token。把 GitHub token 存到 ${dflt}（只存一行），或者设 GH_TOKEN 环境变量。`);
}

/* ------------------------------------------------------- 收集文件 */

function isBinaryBuffer(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i += 1) if (buf[i] === 0) return true;
  return false;
}

/** 走一遍目录，返回 [{path, size, binary, buf}]，path 用 / 分隔。 */
function collectFiles(root) {
  const files = [];
  const walk = (dir) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const abs = path.join(dir, item.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name)) continue;
        walk(abs);
      } else if (item.isFile()) {
        if (SKIP_FILES.has(item.name)) continue;
        const size = fs.statSync(abs).size;
        if (size > 95 * 1024 * 1024) continue; // GitHub 单文件上限 100MB，别硬塞
        const buf = fs.readFileSync(abs);
        const binary = BINARY_EXT.has(path.extname(item.name).toLowerCase()) || isBinaryBuffer(buf);
        files.push({ path: rel, size, binary, buf });
      }
    }
  };
  walk(root);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

/* --------------------------------------------------------------- API */

function makeApi(token) {
  const base = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'LunarLoom-publisher' };
  async function call(method, url, body) {
    const res = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: { ...base, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data && data.message) || text || res.statusText;
      const err = new Error(mask(`${method} ${url} → ${res.status} ${msg}`));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }
  return { call, base };
}

/* --------------------------------------------------------------- 主流程 */

/** 读当前分支的头提交；空仓库返回空串（GitHub 会回 404 或 409）。 */
async function headSha(api, owner, name, branch) {
  try {
    const ref = await api.call('GET', `/repos/${owner}/${name}/git/ref/heads/${branch}`);
    return ref.object.sha;
  } catch (err) {
    if (err.status === 404 || err.status === 409) return '';
    throw err;
  }
}

/**
 * 空仓库不能用 Git Blobs API（会 409「Git Repository is empty」）：
 * git 数据库还没建出来，必须先有第一个提交。这里用 Contents API 塞一个真文件当种子，
 * 之后 blobs / trees 就都能用了。
 */
async function seedEmptyRepo(api, owner, name, branch, root) {
  const candidates = ['LICENSE', 'README.md', '.gitignore'];
  let file = '';
  for (const c of candidates) {
    const abs = path.join(root, c);
    if (fs.existsSync(abs)) { file = c; break; }
  }
  if (!file) throw new Error('仓库是空的，而且本地没有 LICENSE / README.md 可以当种子');
  const content = fs.readFileSync(path.join(root, file)).toString('base64');
  await api.call('PUT', `/repos/${owner}/${name}/contents/${encodeURIComponent(file)}`, {
    message: 'chore: 初始化仓库',
    content,
    branch,
  });
  console.log(`空仓库，先用 ${file} 建了第一个提交（GitHub 的 blobs 接口要求仓库里先有东西）`);
  return headSha(api, owner, name, branch);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (!opts.repo || !/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) {
    throw new Error(`--repo 要写成 owner/仓库名，收到的是：${opts.repo || '(空)'}\n\n${USAGE}`);
  }
  const [owner, name] = opts.repo.split('/');
  const pkg = JSON.parse(fs.readFileSync(path.join(opts.root, 'package.json'), 'utf8'));

  const files = collectFiles(opts.root);
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  console.log(`要发布 ${opts.root}`);
  console.log(`  文件 ${files.length} 个，共 ${(totalBytes / 1048576).toFixed(2)} MB（其中二进制 ${files.filter((f) => f.binary).length} 个）`);

  if (opts.dryRun) {
    console.log('\n前 12 个文件：');
    for (const f of files.slice(0, 12)) console.log(`  ${f.binary ? 'bin' : 'txt'} ${String(f.size).padStart(8)}  ${f.path}`);
    if (opts.asset) {
      const a = path.resolve(opts.asset);
      console.log(`\nRelease 资产：${a} → ${fs.existsSync(a) ? (fs.statSync(a).size / 1048576).toFixed(1) + ' MB' : '文件不存在！'}`);
    }
    console.log('\n(dry-run：没有发任何请求)');
    return;
  }

  const token = loadToken(opts);
  if (!/^(gh[pousr]_|github_pat_)/.test(token)) throw new Error('token 格式不对：应该是 gh*_ 或 github_pat_ 开头的一串。');
  const api = makeApi(token);

  /* 1. 确认身份 */
  const me = await api.call('GET', '/user');
  console.log(`\n已认证：${me.login}`);
  if (me.login.toLowerCase() !== owner.toLowerCase()) {
    console.log(`  注意：token 属于 ${me.login}，但目标是 ${owner} 名下 —— 如果那不是你有权限的组织，后面会失败。`);
  }

  /* 2. 仓库：有就复用，没有就建 */
  let repo = null;
  try {
    repo = await api.call('GET', `/repos/${owner}/${name}`);
    console.log(`仓库已存在：${repo.html_url}（默认分支 ${repo.default_branch}）`);
  } catch (err) {
    if (err.status !== 404) throw err;
    if (!opts.create) throw new Error(`仓库 ${owner}/${name} 不存在，而且指定了 --no-create。`);
    repo = await api.call('POST', owner.toLowerCase() === me.login.toLowerCase() ? '/user/repos' : `/orgs/${owner}/repos`, {
      name,
      description: pkg.description,
      private: opts.visibility === 'private',
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    });
    console.log(`仓库建好了：${repo.html_url}`);
  }

  /* 3. 把整棵树做成一个提交 */
  // 仓库空的话先种一个提交，否则下面第一个 blob 请求就会被 409 挡回来
  let parent = await headSha(api, owner, name, opts.branch);
  if (!parent) parent = await seedEmptyRepo(api, owner, name, opts.branch, opts.root);

  // 二进制先单独转 blob（Git Trees API 的内联 content 只收文本）
  const tree = [];
  for (const f of files) {
    if (f.binary) {
      const blob = await api.call('POST', `/repos/${owner}/${name}/git/blobs`, {
        content: f.buf.toString('base64'),
        encoding: 'base64',
      });
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    } else {
      tree.push({ path: f.path, mode: '100644', type: 'blob', content: f.buf.toString('utf8') });
    }
  }
  const created = await api.call('POST', `/repos/${owner}/${name}/git/trees`, { tree });
  const shown = files.length;
  console.log(`树建好了：${shown} 个文件（${created.sha.slice(0, 10)}）`);

  // 有历史就接在后面，空仓库就是第一个提交
  let parents = parent ? [parent] : [];
  const commit = await api.call('POST', `/repos/${owner}/${name}/git/commits`, {
    message: opts.message || `发布 LunarLoom ${pkg.version}`,
    tree: created.sha,
    parents,
  });
  if (parents.length) {
    await api.call('PATCH', `/repos/${owner}/${name}/git/refs/heads/${opts.branch}`, { sha: commit.sha, force: true });
    console.log(`提交已快进到 ${opts.branch}：${commit.sha.slice(0, 10)}`);
  } else {
    await api.call('POST', `/repos/${owner}/${name}/git/refs`, { ref: `refs/heads/${opts.branch}`, sha: commit.sha });
    if (repo.default_branch !== opts.branch) {
      await api.call('PATCH', `/repos/${owner}/${name}`, { default_branch: opts.branch });
    }
    console.log(`首个提交已推到 ${opts.branch}：${commit.sha.slice(0, 10)}`);
  }

  /* 4. Release + 资产 */
  if (opts.tag) {
    let release = null;
    try {
      release = await api.call('GET', `/repos/${owner}/${name}/releases/tags/${opts.tag}`);
      console.log(`Release ${opts.tag} 已存在，沿用`);
    } catch (err) {
      if (err.status !== 404) throw err;
      release = await api.call('POST', `/repos/${owner}/${name}/releases`, {
        tag_name: opts.tag,
        target_commitish: opts.branch,
        name: `LunarLoom ${opts.tag.replace(/^v/, '')}`,
        body: opts.notes || defaultNotes(pkg),
        draft: false,
        prerelease: false,
      });
      console.log(`Release ${opts.tag} 建好了`);
    }

    if (opts.asset) {
      const file = path.resolve(opts.asset);
      if (!fs.existsSync(file)) throw new Error(`资产文件不存在：${file}`);
      const buf = await fsp.readFile(file);
      const assetName = path.basename(file);
      const existing = (release.assets || []).find((a) => a.name === assetName);
      if (existing) await api.call('DELETE', `/repos/${owner}/${name}/releases/assets/${existing.id}`);
      const started = Date.now();
      const res = await fetch(`${UPLOADS}/repos/${owner}/${name}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, {
        method: 'POST',
        headers: { ...api.base, 'content-type': 'application/zip', 'content-length': String(buf.length) },
        body: buf,
      });
      if (!res.ok) throw new Error(mask(`上传资产失败 ${res.status}：${(await res.text()).slice(0, 300)}`));
      const asset = await res.json();
      console.log(`资产已上传：${asset.name}（${(asset.size / 1048576).toFixed(1)} MB，${((Date.now() - started) / 1000).toFixed(0)}s）`);
      console.log(`下载地址：${asset.browser_download_url}`);
    }
    console.log(`\nRelease 页面：${release.html_url}`);
  }

  console.log(`\n仓库地址：${repo.html_url}`);
  if (!repo.private) console.log('  公开仓库：记得在 Settings → 确认 README 和 LICENSE 显示正常。');
}

/** Release 默认更新说明。 */
function defaultNotes(pkg) {
  return `### 月梭 LunarLoom ${pkg.version}

AI Minecraft 模组工作台：用中文说一句想法，它规划 → 写代码 → 画贴图 → 建模型 → 编译。

**下载**：下面的 \`LunarLoom-${pkg.version}-win32-x64.zip\` 解压即用（绿色版，不写注册表）。

- 需要自己填一个模型 API（DeepSeek / OpenAI / Claude / Gemini / 中转站都行）
- 编译需要 JDK：第一次点编译时自动下载（走国内镜像）
- 基岩版附加包不需要 JDK

详细用法见仓库 README。`;
}

main().catch((err) => {
  console.error(`\n失败：${mask(err.message)}`);
  process.exitCode = 1;
});
