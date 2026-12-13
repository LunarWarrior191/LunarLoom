'use strict';
/**
 * 静态检查 mc_check。
 *
 * 编译能抓语法错，但抓不到「游戏能启动、东西却不出现」这一大类问题：
 * 贴图路径写错、语言文件少一个 key、fabric.mod.json 的入口类名字不符、
 * 模型 parent 指向不存在的原版模型……这些在真实环境里都是致命的。
 *
 * 这个工具把这几类最容易翻车的地方逐条过一遍，输出「问题 / 位置 / 怎么改」。
 */
const fs = require('node:fs');
const path = require('node:path');
const { tree } = require('./fs');

function readJSON(file) {
  const text = fs.readFileSync(file, 'utf8');
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

function walkFiles(root, filter) {
  return tree(root, root, 14).filter((x) => !x.dir && filter(x.path)).map((x) => x.path);
}

/** 认贴图尺寸（只读 PNG 头，不解码）。 */
function pngSize(abs) {
  try {
    const buf = fs.readFileSync(abs);
    if (buf.length < 24) return null;
    if (buf.readUInt32BE(0) !== 0x89504e47) return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch {
    return null;
  }
}

function stripJsonComments(text) {
  return text.replace(/^\s*\/\/.*$/gm, '');
}

const check = {
  name: 'mc_check',
  description: '对本工程的代码与资源做静态检查：JSON 是否合法、贴图路径与尺寸、语言键、模组清单里的入口类。改完代码至少跑一次。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '只检查某个子目录（默认整个工程）' },
    },
  },
  async run(args, ctx) {
    const root = path.resolve(ctx.workspace, args.path || '.');
    const problems = [];
    const notes = [];
    const add = (level, where, message, hint) => problems.push({ level, where, message, hint });

    const loader = ctx.project?.meta?.loader || detectLoader(root);
    const modid = ctx.project?.meta?.modid || '';

    /* ---------- 1. JSON 全部能解析 ---------- */
    const jsonFiles = walkFiles(root, (p) => /\.(json|mcmeta)$/.test(p));
    for (const rel of jsonFiles) {
      const abs = path.join(root, rel);
      try {
        readJSON(abs);
      } catch (err) {
        add('error', rel, `JSON 解析失败：${err.message.split('\n')[0]}`,
          'JSON 不允许注释和尾逗号，用在线格式化核对一下括号。');
        continue;
      }
      // 贴图 .mcmeta 里不能出现中文键
      if (rel.endsWith('.mcmeta')) {
        const data = readJSON(abs);
        if (!data.animation && !data.pack && !data.atlas) {
          add('warn', rel, '这个 .mcmeta 里既没有 animation 也没有 pack 字段', '游戏会忽略它。');
        }
      }
    }

    /* ---------- 2. 模组清单 ---------- */
    const fabricMod = path.join(root, 'src/main/resources/fabric.mod.json');
    if (fs.existsSync(fabricMod)) {
      const mod = readJSON(fabricMod);
      if (!mod.id) add('error', 'fabric.mod.json', '缺少 id 字段');
      if (!/^[a-z0-9_]{2,64}$/.test(mod.id || '')) add('error', 'fabric.mod.json', `id「${mod.id}」不合法（只能小写字母数字下划线）`);
      const entries = [];
      for (const [key, list] of Object.entries(mod.entrypoints || {})) {
        for (const entry of list) entries.push({ key, value: typeof entry === 'string' ? entry : entry?.value });
      }
      if (!entries.length) add('warn', 'fabric.mod.json', '没有任何 entrypoints，模组装上后什么也不会做');
      for (const entry of entries) {
        if (!entry.value) continue;
        const clsPath = entry.value.replace(/\./g, '/');
        const exists = walkFiles(root, (p) => p.endsWith('.java')).some((p) => p.includes(clsPath));
        if (!exists) add('error', 'fabric.mod.json', `entrypoints.${entry.key} 指向的类 ${entry.value} 找不到对应源文件`);
      }
      if (!mod.depends?.minecraft) notes.push('fabric.mod.json 没有写 minecraft 依赖，装到不匹配的版本上会直接崩。');
    }

    const modsToml = ['src/main/resources/META-INF/neoforge.mods.toml', 'src/main/resources/META-INF/mods.toml']
      .map((p) => path.join(root, p))
      .find((p) => fs.existsSync(p));
    if (modsToml) {
      const text = fs.readFileSync(modsToml, 'utf8');
      const rel = path.relative(root, modsToml).replace(/\\/g, '/');
      if (!/modLoader\s*=/.test(text)) add('error', rel, '缺少 modLoader 字段');
      if (!/modId\s*=/.test(text)) add('error', rel, '缺少 modId 字段');
      if (!/\[\[mods\]\]/.test(text)) add('error', rel, '缺少 [[mods]] 段，游戏读不到这个模组');
      if (!/versionRange/.test(text)) add('warn', rel, '没有给 minecraft/loader 写 versionRange');
    }

    /* ---------- 3. 贴图与模型引用 ---------- */
    // 注意：walkFiles(assetRoot, ...) 返回的是相对 assetRoot 的路径，
    // 拼绝对路径时要用 assetRoot，不能再用 root（否则永远找不到文件）。
    const assetRoot = path.join(root, 'src/main/resources/assets');
    if (fs.existsSync(assetRoot)) {
      const pngs = walkFiles(assetRoot, (p) => p.endsWith('.png'));
      for (const rel of pngs) {
        const size = pngSize(path.join(assetRoot, rel));
        if (!size) { add('error', rel, '不是有效的 PNG'); continue; }
        const { width, height } = size;
        if (width !== height && height % width !== 0) {
          add('warn', rel, `尺寸 ${width}×${height} 不是正方形，也不是动画帧带`, '方块/物品贴图通常 16×16；动画贴图是宽不变、高为整数倍。');
        }
        if (width > 256) add('warn', rel, `贴图 ${width}px 太大`, '游戏里会被缩到 16px，细节全丢了。');
      }
      const models = walkFiles(assetRoot, (p) => p.includes('/models/') && p.endsWith('.json'));
      const modelIds = new Set(models.map((p) => {
        const m = p.match(/assets\/([^/]+)\/models\/(.+)\.json$/);
        return m ? `${m[1]}:${m[2]}` : '';
      }));
      for (const rel of models) {
        const data = readJSON(path.join(assetRoot, rel));
        if (data.parent && !data.parent.includes(':') && !['item/generated', 'item/handheld', 'block/block', 'builtin/entity'].includes(data.parent)
          && !data.parent.startsWith('block/') && !data.parent.startsWith('item/')) {
          add('warn', rel, `parent「${data.parent}」看起来不像原版模型路径`);
        }
        for (const [key, value] of Object.entries(data.textures || {})) {
          if (typeof value !== 'string' || value.startsWith('#')) continue;
          // 模型里的 mymod:item/gem 对应 assets/mymod/textures/item/gem.png
          const [ns, rest] = value.includes(':') ? value.split(':') : [modid, value];
          const png = path.join(assetRoot, ns, 'textures', `${rest}.png`);
          if (!fs.existsSync(png)) {
            add('error', rel, `贴图 ${value} 不存在（应为 assets/${ns}/textures/${rest}.png）`, '先 mc_texture 画出来，或者改模型里的贴图名。');
          }
        }
      }
      // 模型名大小写：游戏对路径大小写敏感
      const missingRefs = [];
      for (const rel of walkFiles(assetRoot, (p) => p.includes('/blockstates/') && p.endsWith('.json'))) {
        const data = readJSON(path.join(assetRoot, rel));
        for (const variant of Object.values(data.variants || {})) {
          const list = Array.isArray(variant) ? variant : [variant];
          for (const v of list) {
            if (!v?.model) continue;
            const id = v.model.includes(':') ? v.model : `${modid}:${v.model}`;
            if (!modelIds.has(id)) missingRefs.push(`${rel} → ${v.model}`);
          }
        }
      }
      for (const ref of missingRefs.slice(0, 8)) {
        add('error', ref.split(' → ')[0], `blockstate 指向的模型 ${ref.split(' → ')[1]} 不存在`);
      }
    }

    /* ---------- 4. 语言文件 ---------- */
    const langDir = path.join(assetRoot, modid || '', 'lang');    if (fs.existsSync(langDir)) {
      const files = fs.readdirSync(langDir).filter((f) => f.endsWith('.json'));
      const tables = {};
      for (const f of files) {
        try { tables[f] = readJSON(path.join(langDir, f)); } catch { /* 上面已报 */ }
      }
      const en = tables['en_us.json'];
      const zh = tables['zh_cn.json'];
      if (en && zh) {
        const enKeys = new Set(Object.keys(en));
        const zhKeys = new Set(Object.keys(zh));
        for (const key of enKeys) if (!zhKeys.has(key)) notes.push(`zh_cn.json 少了 key：${key}`);
        for (const key of zhKeys) if (!enKeys.has(key)) notes.push(`en_us.json 少了 key：${key}`);
      }
      if (en) {
        for (const [key, value] of Object.entries(en)) {
          if (typeof value !== 'string') add('warn', 'lang/en_us.json', `${key} 的值不是字符串`);
          if (key !== key.toLowerCase()) add('warn', 'lang/en_us.json', `${key} 含大写，游戏的 key 一律小写`);
        }
      }
    } else {
      notes.push('还没有 lang 目录；物品/方块的名字会显示成 untranslated。');
    }

    /* ---------- 5. Java 粗检 ---------- */
    const javaFiles = walkFiles(root, (p) => p.endsWith('.java'));
    for (const rel of javaFiles) {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      const pkg = (text.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
      if (!pkg) { add('error', rel, '缺少 package 声明'); continue; }
      const expected = pkg.replace(/\./g, '/');
      if (!rel.replace(/\\/g, '/').includes(expected)) {
        add('error', rel, `package 是 ${pkg}，但文件不在 ${expected}/ 下`, 'Java 要求目录结构和包名一致。');
      }
      const open = (text.match(/\{/g) || []).length;
      const close = (text.match(/\}/g) || []).length;
      if (open !== close) add('error', rel, `大括号不配对（{ ${open} / } ${close}）`, '通常是粘贴时漏了结尾。');
      if (/\bimport\s+net\.minecraft\./.test(text) && loader === 'fabric' && !/yarn|fabric/i.test(text)) {
        notes.push(`${rel} 用了 net.minecraft 的类名，Fabric 用的是 Yarn 映射，注意核对类名。`);
      }
    }

    /* ---------- 6. 配方 ---------- */
    const recipeFiles = walkFiles(root, (p) => p.includes('/recipes/') && p.endsWith('.json'));
    for (const rel of recipeFiles) {
      const data = readJSON(path.join(root, rel));
      if (!data.type) add('error', rel, '配方缺少 type');
      if (data.type === 'minecraft:crafting_shaped' && (!data.pattern || !data.key)) {
        add('error', rel, '有序配方需要 pattern 和 key');
      }
      if (data.type === 'minecraft:crafting_shaped') {
        const widths = new Set((data.pattern || []).map((row) => row.length));
        if (widths.size > 1) add('error', rel, 'pattern 每行长度必须一致');
      }
      if (data.result && !data.result.item && !data.result.id) add('error', rel, 'result 里缺少 item/id');
    }

    /* ---------- 7. 基岩版附加包 ---------- */
    const bpDir = path.join(root, 'BP');
    const rpDir = path.join(root, 'RP');
    if (fs.existsSync(bpDir) || fs.existsSync(rpDir)) {
      const manifests = [['BP', path.join(bpDir, 'manifest.json')], ['RP', path.join(rpDir, 'manifest.json')]];
      const uuids = new Map();
      for (const [label, file] of manifests) {
        if (!fs.existsSync(file)) { add('error', label, '缺少 manifest.json', '附加包必须带清单，否则游戏读不到。'); continue; }
        let man;
        try { man = readJSON(file); } catch (err) { add('error', `${label}/manifest.json`, `解析失败：${err.message.split('\n')[0]}`); continue; }
        const header = man.header || {};
        if (!header.uuid) add('error', `${label}/manifest.json`, 'header 缺少 uuid');
        else if (uuids.has(header.uuid)) add('error', `${label}/manifest.json`, `uuid 和 ${uuids.get(header.uuid)} 重复`, '两个包用同一个 uuid，游戏只会加载一个。');
        else uuids.set(header.uuid, label);
        if (!header.version) add('error', `${label}/manifest.json`, 'header 缺少 version');
        if (!Array.isArray(man.modules) || !man.modules.length) add('error', `${label}/manifest.json`, '缺少 modules');
        for (const mod of man.modules || []) {
          if (!mod.uuid) add('error', `${label}/manifest.json`, 'modules 里有条目缺少 uuid');
          else if (uuids.has(mod.uuid)) add('error', `${label}/manifest.json`, `模块 uuid 和 ${uuids.get(mod.uuid)} 重复`);
          else uuids.set(mod.uuid, label);
        }
        const types = (man.modules || []).map((m) => m.type);
        if (label === 'BP' && !types.includes('data')) add('warn', 'BP/manifest.json', '没有 type=data 的模块，行为包不会生效');
        if (label === 'RP' && !types.includes('resources')) add('warn', 'RP/manifest.json', '没有 type=resources 的模块，资源包不会生效');
      }

      // 自定义方块引用的贴图要真的存在：基岩版找不到就静默显示成紫黑格
      const texDir = path.join(rpDir, 'textures', 'blocks');
      const texNames = new Set();
      if (fs.existsSync(texDir)) {
        for (const f of fs.readdirSync(texDir)) if (f.endsWith('.png')) texNames.add(f.replace(/\.png$/, ''));
      }
      const blockIds = [];
      const blockDir = path.join(bpDir, 'blocks');
      for (const rel of walkFiles(blockDir, (p) => p.endsWith('.json'))) {
        let data;
        try { data = readJSON(path.join(blockDir, rel)); } catch { continue; }
        const def = data['minecraft:block'] || {};
        const id = def.description?.identifier;
        if (!id) { add('error', `BP/blocks/${rel}`, '没有 description.identifier', '方块必须有 identifier，形如 mymod:ruby_block。'); continue; }
        blockIds.push(id);
        if (!id.includes(':')) add('warn', `BP/blocks/${rel}`, `identifier「${id}」没写命名空间`, '建议用 模组id:名字。');
        const instances = def.components?.['minecraft:material_instances'] || {};
        for (const [face, inst] of Object.entries(instances)) {
          const tex = inst?.texture;
          if (!tex || tex.startsWith('#')) continue;
          if (texNames.size && !texNames.has(tex)) {
            add('error', `BP/blocks/${rel}`, `贴图「${tex}」不在 RP/textures/blocks 里（${face} 面）`,
              `用 mc_texture 画到 RP/textures/blocks/${tex}.png，或者把 material_instances 里的名字改成已有的。`);
          }
        }
      }

      // 语言：每个方块都该有名字，否则游戏里显示成 tile.xxx.name
      const langFiles = walkFiles(path.join(bpDir, 'texts'), (p) => p.endsWith('.lang'));
      if (blockIds.length && !langFiles.length) {
        notes.push('BP/texts 里没有 .lang 文件，方块名字会显示成原始 key。');
      }
      for (const rel of langFiles) {
        const text = fs.readFileSync(path.join(bpDir, 'texts', rel), 'utf8');
        for (const id of blockIds) {
          if (!text.includes(`tile.${id}.name`)) {
            add('warn', `BP/texts/${rel}`, `少了 tile.${id}.name`, '没有这条，游戏里方块名字会显示成 key。');
          }
        }
      }
    }

    const summary = problems.length === 0
      ? `检查通过：${jsonFiles.length} 个 JSON、${javaFiles.length} 个 Java 文件、${walkFiles(root, (p) => p.endsWith('.png')).length} 张贴图都没发现问题。`
      : `发现 ${problems.filter((p) => p.level === 'error').length} 个错误、${problems.filter((p) => p.level === 'warn').length} 个警告。`;

    const lines = [summary];
    for (const p of problems.slice(0, 40)) {
      lines.push(`${p.level === 'error' ? '✗' : '!'} ${p.where}：${p.message}${p.hint ? `\n    → ${p.hint}` : ''}`);
    }
    if (notes.length) {
      lines.push('', '提示：');
      for (const n of notes.slice(0, 12)) lines.push(`· ${n}`);
    }

    return {
      ok: problems.every((p) => p.level !== 'error'),
      content: lines.join('\n'),
      meta: {
        kind: 'check',
        errors: problems.filter((p) => p.level === 'error').length,
        warnings: problems.filter((p) => p.level === 'warn').length,
        problems: problems.slice(0, 40),
      },
    };
  },
};

function detectLoader(root) {
  if (fs.existsSync(path.join(root, 'src/main/resources/fabric.mod.json'))) return 'fabric';
  if (fs.existsSync(path.join(root, 'src/main/resources/META-INF/neoforge.mods.toml'))) return 'neoforge';
  if (fs.existsSync(path.join(root, 'src/main/resources/META-INF/mods.toml'))) return 'forge';
  if (fs.existsSync(path.join(root, 'BP/manifest.json'))) return 'bedrock';
  return '';
}

module.exports = { tool: check, detectLoader, pngSize, stripJsonComments };