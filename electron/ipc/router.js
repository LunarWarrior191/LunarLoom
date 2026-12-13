'use strict';
/**
 * IPC 路由：渲染层能做的事，全在这里列清楚。
 *
 * 约定：
 *   · 渲染层永远通过 window.api.<域>.<方法>() 调用，不直接碰 node；
 *   · 每个 handler 返回 {ok, data} 或 {ok:false, error}，绝不让异常穿过 IPC 变成
 *     一段没人看得懂的 "Error invoking remote method"；
 *   · 与模型相关的事件是单向推送（kernel:event），不进 invoke 返回值。
 */
const fs = require('node:fs');
const path = require('node:path');
const { ipcMain, dialog, shell, BrowserWindow, app } = require('electron');
const config = require('../core/config');
const log = require('../core/logger');
const { dirs, ensureDirs, resolveInside } = require('../core/paths');
const targets = require('../mc/targets');
const scaffold = require('../mc/scaffold');
const toolchain = require('../mc/toolchain');
const store = require('../projects/store');
const assets = require('../projects/assets');
const { Kernel } = require('../kernel/agent');
const presets = require('../llm/presets');
const llm = require('../llm/client');

/** 每个工程一个内核实例（可以多个工程同时在跑，互不干扰）。 */
const kernels = new Map();

function ok(data) { return { ok: true, data }; }
function fail(error) { return { ok: false, error: String(error?.message || error) }; }

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return ok(await fn(...args));
    } catch (err) {
      log.warn(`IPC ${channel} 失败：`, err.message);
      return fail(err);
    }
  });
}

function broadcast(projectId, event) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('kernel:event', { projectId, event });
  }
}

function kernelFor(projectId) {
  if (kernels.has(projectId)) return kernels.get(projectId);
  const project = store.get(projectId);
  if (!project) throw new Error('工程不存在');
  const kernel = new Kernel({
    project: withFiles(project),
    config: config.get(),
    emit: (event) => {
      store.appendEvent(projectId, event);
      broadcast(projectId, event);
    },
    workspace: project.workspace,
  });
  kernels.set(projectId, kernel);
  return kernel;
}

function withFiles(project) {
  const scanned = assets.scan(project.id, { limit: 200 });
  return {
    ...project,
    files: scanned.files.filter((f) => f.group === 'code' || f.group === 'model').map((f) => f.path).slice(0, 80),
  };
}

function register() {
  /* ---------------------------------------------------------------- 配置 */
  handle('config:get', () => config.publicView());
  handle('config:save', (incoming) => {
    const clean = config.fromRenderer(incoming);
    config.patch(clean);
    for (const kernel of kernels.values()) kernel.config = config.get();
    return config.publicView();
  });
  handle('config:presets', () => presets);
  handle('config:testProfile', async (profile) => {
    const cfg = config.get();
    const resolved = profile?.id
      ? { ...(cfg.llm.profiles.find((p) => p.id === profile.id) || {}), ...profile }
      : profile;
    const merged = { ...resolved, apiKey: resolved.apiKey && !resolved.apiKey.startsWith(config.MASK) ? resolved.apiKey : (cfg.llm.profiles.find((p) => p.id === resolved.id)?.apiKey || '') };
    return llm.testProfile(merged);
  });

  /* ---------------------------------------------------------------- 版本 */
  handle('targets:families', () => targets.families());
  handle('targets:list', () => targets.allWithBedrock());
  handle('targets:java', (id) => {
    const t = targets.get(id);
    return t ? t.java : 17;
  });

  /* ---------------------------------------------------------------- 工程 */
  handle('project:list', () => store.list());

  handle('project:create', async (payload) => {
    const target = targets.get(payload.targetId) || targets.BEDROCK;
    const modid = require('../mc/templates/common').sanitizeModId(payload.modid || 'mymod');
    const project = store.create({
      name: payload.name || modid,
      target,
      modid,
      packageName: payload.packageName,
      description: payload.description,
      authors: payload.authors,
    });
    const result = await scaffold.scaffold({
      dir: dirs.projectWorkspace(project.id),
      target,
      modid,
      name: payload.name || modid,
      packageName: payload.packageName,
      description: payload.description,
      authors: payload.authors,
    });
    const meta = store.touch(project.id, {
      scaffolded: true,
      meta: { ...project.meta, ...result.meta },
      status: 'ready',
    });
    config.patch({ paths: { lastProject: project.id } });
    return { project: meta, files: result.files };
  });

  handle('project:open', (id) => {
    const project = store.get(id);
    if (!project) throw new Error('工程不存在');
    config.patch({ paths: { lastProject: id } });
    return {
      project: withFiles(project),
      transcript: store.readTranscript(id),
      assets: assets.scan(id),
    };
  });

  handle('project:update', (id, patch) => store.touch(id, patch));
  handle('project:delete', (id) => {
    const kernel = kernels.get(id);
    if (kernel) { kernel.stop(); kernels.delete(id); }
    return store.remove(id);
  });
  handle('project:transcript', (id, opts) => store.readTranscript(id, opts));
  handle('project:clearTranscript', (id) => { store.clearTranscript(id); return true; });

  /* ---------------------------------------------------------------- 内核 */
  handle('kernel:send', async ({ projectId, text, quiet }) => {
    const kernel = kernelFor(projectId);
    const project = store.get(projectId);
    kernel.project = withFiles(project);
    kernel.config = config.get();
    kernel.emit({ type: 'history_mark' });
    // 开工前留一版：用户随时能退回来（界面上「资产 → 历史版本」）
    try { store.snapshot(projectId, '开工前'); } catch (err) { log.warn('快照失败：', err.message); }
    // 不 await：立刻返回，事件从 kernel:event 推过来
    kernel.run(text, { quiet: !!quiet }).catch((err) => {
      log.error('内核异常退出：', err.message);
      broadcast(projectId, { type: 'failed', error: err.message });
    });
    store.touch(projectId, { status: 'running', title: project.title || text.slice(0, 24) });
    return { started: true };
  });

  /* ---------------------------------------------------------------- 历史版本 */
  handle('versions:list', (projectId) => store.listVersions(projectId));
  handle('versions:snapshot', (projectId, label) => store.snapshot(projectId, label || '手动保存'));
  handle('versions:restore', (projectId, name) => {
    store.restoreVersion(projectId, name);
    broadcast(projectId, { type: 'notice', text: '已恢复到这一版，可以继续改。' });
    return true;
  });

  /* ---------------------------------------------------------------- 分支 */
  handle('project:branch', (projectId, name) => store.branch(projectId, { name }));

  handle('project:rename', (projectId, name) => {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('名字不能为空');
    const next = store.touch(projectId, { name: clean, title: clean });
    if (!next) throw new Error('工程不存在');
    return next;
  });

  /* ---------------------------------------------------------------- 链式小工具 */
  /** 贴图工坊和建模工坊共用的一点点准备：工程 + modid + 工具上下文。 */
  function workshopContext(projectId) {
    const project = store.get(projectId);
    if (!project) throw new Error('工程不存在');
    return {
      project,
      modid: project.meta?.modid || 'mymod',
      ctx: {
        workspace: project.workspace,
        project,
        config: config.get(),
        signal: new AbortController().signal,
        emit: () => {},
      },
    };
  }

  /** 贴图默认落到哪：基岩版和 Java 版目录不一样，方块/物品/界面也分开。 */
  function texturePath(project, modid, kind, name) {
    const file = `${name || Date.now().toString(36)}.png`;
    if (project.meta?.loader === 'bedrock') {
      return `RP/textures/${kind === 'block' ? 'blocks' : 'items'}/${file}`;
    }
    const dir = kind === 'block' ? 'block' : kind === 'gui' ? 'gui' : 'item';
    return `src/main/resources/assets/${modid}/textures/${dir}/${file}`;
  }

  /** 界面下拉框要的图案/形状清单，直接读引擎里的表。 */
  handle('tools:textureOptions', () => {
    const texture = require('../tools/texture');
    return {
      patterns: texture.PATTERNS,
      shapes: texture.SHAPES,
      // 色板：界面上点名用，做一套系列方块时十几块得是同一个色系
      palettes: texture.PALETTES.map((p) => ({ id: p.id, name: p.name, base: p.base, shade: p.shade, light: p.light })),
    };
  });

  // 贴图工坊：不开对话，直接用 mc_texture 画一张放到工程里
  handle('tools:texture', async ({ projectId, prompt, kind, size, targetPath, pattern, shape, colors, seed, frames, pingpong, name, palette }) => {
    const { project, modid, ctx } = workshopContext(projectId);
    const toolKit = require('../tools');
    const rel = targetPath || texturePath(project, modid, kind, name);
    const result = await toolKit.execute('mc_texture', {
      path: rel, prompt, kind, size, pattern, shape, colors, seed, frames, pingpong, palette,
    }, ctx);
    if (!result.ok) throw new Error(result.content);
    broadcast(projectId, { type: 'artifact', kind: 'texture', path: result.meta?.path || rel });
    return { path: result.meta?.path || rel, meta: result.meta || {} };
  });

  /**
   * 一次画好几张候选（不落盘），界面拿去做「挑一张」。
   * 选中的那张再走 tools:texture 带同一个 seed 落盘 —— 预览和成品一定一致。
   */
  handle('tools:textureVariants', async ({ projectId, prompt, kind, size, pattern, shape, colors, count, seedBase, palette }) => {
    const { modid } = workshopContext(projectId);
    const { proceduralTexture, normalizePalette } = require('../tools/texture');
    const png = require('../core/png');
    const base = seedBase === undefined || seedBase === null ? 0 : String(seedBase);
    const n = Math.max(1, Math.min(9, Number(count) || 4));
    const pal = normalizePalette(palette);
    const opts = {
      prompt,
      size: Number(size) || 16,
      kind: kind === 'block' || kind === 'gui' ? kind : 'item',
      pattern: pattern || undefined,
      shape: shape || undefined,
      colors: Math.max(3, Math.min(9, Number(colors) || 5)),
      palette: pal,
    };
    // 每张候选的 seed 都回给界面：选中那张就用这个 seed 落盘，预览和成品一定一致
    const variants = [];
    for (let i = 0; i < n; i += 1) {
      const seed = `${base}#${i}`;
      const img = proceduralTexture({ ...opts, seed });
      variants.push({ seed, dataURL: `data:image/png;base64,${png.encode(img).toString('base64')}` });
    }
    return { modid, variants, pattern: pattern || null, shape: shape || null };
  });

  // 读上传的文本文件（把用户拖进来的说明/代码带进对话上下文）
  handle('uploads:read', (projectId, relPath) => {
    const abs = resolveInside(dirs.project(projectId), relPath);
    const stat = fs.statSync(abs);
    if (stat.size > 200 * 1024) return { path: relPath, skipped: true, reason: '文件太大' };
    if (!/\.(txt|md|json|java|kt|toml|gradle|properties|yml|yaml|lang|xml|js|ts|css|html)$/i.test(abs)) {
      return { path: relPath, skipped: true, reason: '不是文本文件' };
    }
    return { path: relPath, content: fs.readFileSync(abs, 'utf8') };
  });

  handle('kernel:stop', (projectId) => {
    const kernel = kernels.get(projectId);
    if (kernel) {
      kernel.stop();
    } else {
      // 没有内核实例还留着界面上的「忙碌」：多半是重启后打开的老工程。
      // 这里补一条 run_end，界面才收得回来；否则停止键点一整天都没反应。
      broadcast(projectId, { type: 'run_end', how: 'stopped', ms: 0 });
    }
    store.touch(projectId, { status: 'idle' });
    return { stopped: !!kernel, running: !!kernel && kernel.running };
  });

  handle('kernel:steer', (projectId, text) => {
    const kernel = kernels.get(projectId);
    if (!kernel) throw new Error('这个工程没有在跑');
    // 内核自己会把这条插话作为 user 事件广播出去（同时写进对话记录），这里不重复记
    return kernel.steer(text);
  });

  handle('kernel:status', (projectId) => {
    const kernel = kernels.get(projectId);
    if (!kernel) return { running: false };
    return {
      running: kernel.running,
      todos: kernel.todos,
      goal: kernel.goal,
      usage: kernel.usage,
      ctx: kernel.contextRatio(),
      lastBuild: kernel.lastBuild,
    };
  });

  handle('kernel:plan', async ({ projectId, text }) => {
    // 规划不落盘，所以没有工程也能先拆创意
    const kernel = projectId ? kernelFor(projectId) : new Kernel({
      project: { id: '__draft__', name: '草稿', meta: { loader: 'fabric', mc: '1.21.1' } },
      config: config.get(),
      emit: () => {},
      workspace: dirs.projectsRoot(),
    });
    kernel.config = config.get();
    return kernel.plan(text);
  });

  /* ---------------------------------------------------------------- 资产 */
  handle('assets:scan', (projectId) => assets.scan(projectId));
  handle('assets:read', (projectId, relPath) => assets.readFile(projectId, relPath));

  // 建模工坊：和贴图工坊一样，不开对话就出一份模型文件。
  // 生成逻辑还是 tools/model.js 那一份 —— 界面上点出来的和 AI 调出来的是同一套代码。
  handle('tools:model', async (payload) => {
    const {
      projectId, kind, name, namespace, form, shape, textures, size, handheld, layers,
      paint, prompt, lang, langName, boxes, texture, seed, colors,
    } = payload;
    const { project, modid, ctx } = workshopContext(projectId);
    const toolKit = require('../tools');
    const out = await toolKit.execute('mc_model', {
      kind,
      namespace: namespace || modid,
      name,
      form,
      shape: shape || form,
      textures,
      size,
      handheld,
      layers,
      paint,
      prompt,
      lang,
      langName,
      boxes,
      texture,
      seed,
      colors,
    }, { ...ctx, allowedTools: [] });
    if (!out.ok) throw new Error(out.content);
    const rel = out.meta?.path || '';
    // 把写出来的内容读回来给界面画预览（省得再走一次通道）
    let preview = null;
    try {
      const abs = path.join(dirs.projectWorkspace(projectId), rel);
      preview = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch { /* 预览失败不影响文件本身 */ }
    return {
      path: rel,
      model: preview,
      files: out.meta?.files || [rel],
      slots: out.meta?.slots || {},
      shape: out.meta?.shape || shape || form || '',
      missing: out.meta?.missing || [],
      content: out.content,
    };
  });

  /** 形态清单给建模工坊的下拉框用（每个形态带中文名和它要哪几张图）。 */
  handle('tools:modelOptions', () => {
    const { SHAPES } = require('../tools/model-forms');
    return {
      shapes: Object.entries(SHAPES).map(([id, s]) => ({
        id, name: s.name, slots: s.slots, state: s.state,
        models: Object.keys(s.models).length,
      })),
    };
  });
  handle('assets:bundle', (projectId, opts) => {
    const project = store.get(projectId);
    if (!project) throw new Error('工程不存在');
    const result = assets.bundle(project, opts);
    return { name: result.name, size: result.size, file: result.file };
  });
  handle('assets:saveAs', async (projectId, relPath) => {
    const abs = path.join(dirs.projectWorkspace(projectId), relPath);
    const res = await dialog.showSaveDialog({
      defaultPath: path.basename(abs),
      filters: [{ name: '文件', extensions: [path.extname(abs).slice(1) || '*'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.copyFileSync(abs, res.filePath);
    return { file: res.filePath };
  });
  handle('assets:openFolder', (projectId, relPath) => {
    const abs = relPath
      ? path.join(dirs.projectWorkspace(projectId), relPath)
      : dirs.projectWorkspace(projectId);
    if (fs.existsSync(abs)) shell.showItemInFolder(abs);
    else shell.openPath(path.dirname(abs));
    return true;
  });
  handle('assets:openExternal', (projectId, relPath) => {
    const abs = resolveInside(dirs.projectWorkspace(projectId), relPath);
    shell.openPath(abs);
    return abs;
  });

  /* ---------------------------------------------------------------- 上传 */
  handle('uploads:pick', async (projectId) => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '参考', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'json', 'md', 'java'] },
        { name: '全部', extensions: ['*'] },
      ],
    });
    if (res.canceled) return [];
    const out = [];
    for (const file of res.filePaths) {
      const name = path.basename(file);
      const dest = path.join(dirs.projectUploads(projectId), name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
      const stat = fs.statSync(dest);
      out.push({ name, size: stat.size, path: path.relative(dirs.project(projectId), dest).replace(/\\/g, '/') });
    }
    return out;
  });

  /* ---------------------------------------------------------------- 编译 / 工具链 */
  handle('toolchain:diagnose', () => toolchain.diagnose());
  handle('toolchain:installJdk', async (release) => {
    broadcast('__toolchain__', { type: 'progress', phase: 'start' });
    const result = await toolchain.installJava(release || config.get().toolchain.jdkRelease || 21, (p) => {
      broadcast('__toolchain__', { type: 'progress', ...p });
    });
    return result;
  });
  handle('toolchain:installGradle', async (version) => {
    const result = await toolchain.installGradle(version || config.get().toolchain.gradleVersion || '8.10.2', (p) => {
      broadcast('__toolchain__', { type: 'progress', ...p });
    });
    return result;
  });
  handle('build:run', async (projectId) => {
    const kernel = kernelFor(projectId);
    const project = store.get(projectId);
    const build = require('../mc/build');
    const result = await build.build({
      dir: project.workspace,
      target: { ...project.target, loader: project.meta.loader, java: project.meta.java },
      meta: { modid: project.meta.modid, name: project.name },
      onLog: (line) => broadcast(projectId, { type: 'build_log', line }),
      onProgress: (p) => broadcast(projectId, { type: 'progress', ...p }),
    });
    store.touch(projectId, { lastBuild: { ok: result.ok, at: Date.now(), errors: result.errors || [] } });
    kernel.lastBuild = { ok: result.ok, summary: result.ok ? '通过' : '失败', errors: result.errors };
    if (result.ok) store.touch(projectId, { lastJar: result.artifact });
    broadcast(projectId, { type: 'build_done', ok: result.ok, artifact: result.artifact, errors: result.errors || [] });
    return { ok: result.ok, artifact: result.artifact, errors: result.errors || [], log: (result.log || '').slice(-8000) };
  });

  /* ---------------------------------------------------------------- 应用信息 */
  handle('app:meta', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: `${process.platform}-${process.arch}`,
    paths: {
      userData: dirs.root(),
      projects: dirs.projectsRoot(),
      toolchain: dirs.toolchain(),
      logs: dirs.logs(),
    },
    logFile: log.logFile(),
  }));
  handle('app:openPath', (target) => {
    const map = {
      userData: dirs.root(),
      projects: dirs.projectsRoot(),
      toolchain: dirs.toolchain(),
      logs: dirs.logs(),
    };
    const abs = map[target] || target;
    shell.openPath(abs);
    return abs;
  });
  handle('app:logTail', (lines = 200) => {
    try {
      const text = fs.readFileSync(log.logFile(), 'utf8').split('\n');
      return text.slice(-lines).join('\n');
    } catch {
      return '（还没有日志）';
    }
  });
  handle('app:revealFile', (abs) => {
    if (fs.existsSync(abs)) shell.showItemInFolder(abs);
    return true;
  });
}

module.exports = { register, kernels, broadcast };
