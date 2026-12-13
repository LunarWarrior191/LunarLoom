'use strict';
/**
 * 模型工具 mc_model。
 *
 * 写的是 Minecraft 的 JSON 模型 / 方块状态 / Blockbench 工程。
 * 这些文件格式死板、字段名一错游戏就静默不显示（或者整块变成紫黑格），
 * 所以不交给模型自己拼 JSON，而是让它说「什么形态、贴图叫什么」。
 *
 * 形态表在 model-forms.js：一个形态 = 模型文件 + 方块状态 + 贴图槽，
 * 三样必须成对出现，缺一个这块方块就立不起来。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveInside } = require('../core/paths');
const png = require('../core/png');
const forms = require('./model-forms');
const { proceduralTexture } = require('./texture');

function uuid() {
  return crypto.randomUUID();
}

function write(ctx, relPath, obj) {
  const abs = resolveInside(ctx.workspace, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return path.relative(ctx.workspace, abs).replace(/\\/g, '/');
}

/** 读 JSON（缺文件返回 null），用于合并 lang。 */
function readJsonSafe(abs) {
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 老接口 */

/** 物品模型：一张贴图，平的（generated）或拿在手里的（handheld）。 */
function itemModel({ namespace, name, texture, handheld, layers }) {
  const textures = {};
  if (Array.isArray(layers) && layers.length) {
    layers.forEach((tex, i) => { textures[`layer${i}`] = tex.includes(':') ? tex : `${namespace}:item/${tex}`; });
  } else {
    const tex = texture || `${namespace}:item/${name}`;
    textures.layer0 = tex.includes(':') ? tex : `${namespace}:item/${tex}`;
  }
  return { parent: handheld ? 'item/handheld' : 'item/generated', textures };
}

/** 方块模型：只写一个模型文件（不要方块状态时用）。 */
function blockModel({ namespace, name, form = 'cube_all', textures = {} }) {
  const set = forms.buildShapeSet({ namespace, name, shape: form, textures });
  return set.models.find((m) => m.rel.endsWith(`/block/${name}.json`))?.json || set.models[0].json;
}

/** 方块状态：一个变体，指向自己的模型。 */
function blockState({ namespace, name, model }) {
  return {
    variants: {
      '': { model: model || `${namespace}:block/${name}` },
    },
  };
}

/** Blockbench 工程：一个由若干立方体组成的模型，可直接在 Blockbench 里打开继续改。 */
function bbmodel({ name, size = [16, 16, 16], origin = [0, 0, 0], textureSize = [16, 16], texture = 'texture.png', cubes = null }) {
  const [sx, sy, sz] = size;
  const [ox, oy, oz] = origin;
  const list = cubes || [{ from: [ox, oy, oz], to: [ox + sx, oy + sy, oz + sz] }];
  const texId = '0';
  const elements = list.map((cube) => {
    const faces = {};
    for (const face of ['north', 'east', 'south', 'west', 'up', 'down']) {
      faces[face] = { uv: [0, 0, textureSize[0], textureSize[1]], texture: Number(texId) };
    }
    return {
      name: cube.name || 'cube',
      from: cube.from,
      to: cube.to,
      faces,
      type: 'cube',
      uuid: uuid(),
    };
  });
  return {
    meta: { format_version: '4.10', model_format: 'java_block', box_uv: false },
    name,
    model_identifier: '',
    visible_box: [1, 1, 0],
    variable_placeholders: '',
    variable_placeholder_buttons: [],
    timeline_setups: [],
    unhandled_root_fields: {},
    resolution: { width: textureSize[0], height: textureSize[1] },
    elements,
    outliner: elements.map((e) => e.uuid),
    textures: [{
      path: '', name: texture, folder: '', namespace: '', id: texId,
      width: textureSize[0], height: textureSize[1], uv_width: textureSize[0], uv_height: textureSize[1],
      particle: false, render_mode: 'default', visible: true, mode: 'bitmap', saved: false, uuid: uuid(),
    }],
  };
}

/* ------------------------------------------------------------------ 整套 */

/**
 * 方块物品的物品模型该指向哪个模型。
 *
 * 台阶/楼梯指向自己的那半个模型（物品栏里看着就是个台阶），
 * 栅栏/墙/玻璃板指向 *_inventory，十字草这类要单独一张物品贴图。
 */
function itemTarget({ namespace, name, shape }) {
  if (shape === 'fence' || shape === 'wall' || shape === 'button') {
    return { parent: `${namespace}:block/${name}_inventory` };
  }
  if (shape === 'cross' || shape === 'tinted_cross') {
    return null; // 走 item/generated
  }
  return { parent: `${namespace}:block/${name}` };
}

/** 把 lang 词条并进已有的语言文件（没有就新建）。 */
function mergeLang(ctx, namespace, entries) {
  const written = [];
  for (const [locale, text] of Object.entries(entries)) {
    const rel = `src/main/resources/assets/${namespace}/lang/${locale}.json`;
    const abs = resolveInside(ctx.workspace, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const existing = readJsonSafe(abs) || {};
    const merged = { ...existing, ...text };
    fs.writeFileSync(abs, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    written.push(rel);
  }
  return written;
}

/** 给每个贴图槽画一张 PNG（用不上生图 API，秒出）。 */
function paintSlots(ctx, { namespace, name, shape, slots, prompt, seed, colors }) {
  const out = {};
  for (const [slot, file] of Object.entries(slots)) {
    if (file.includes(':')) continue; // 用户指定了别的命名空间，不去碰
    const rel = `src/main/resources/assets/${namespace}/textures/block/${file}.png`;
    const pattern = forms.SLOT_PATTERN[slot] || null;
    const img = proceduralTexture({
      prompt: `${prompt || name}${slot === 'all' ? '' : ` ${slot}`}`,
      size: 16,
      kind: shape === 'cross' || shape === 'tinted_cross' ? 'item' : 'block',
      pattern: shape === 'cross' || shape === 'tinted_cross' ? undefined : (pattern || undefined),
      shape: shape === 'cross' || shape === 'tinted_cross' ? 'shard' : undefined,
      colors: colors || 5,
      seed: `${name}|${slot}|${seed ?? 0}`,
    });
    const abs = resolveInside(ctx.workspace, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, png.encode(img));
    out[slot] = rel;
  }
  return out;
}

/**
 * 一键整套：方块状态 + 全部模型 + 物品模型 +（可选）贴图 + 语言词条。
 * @returns {{files:string[], missing:string[], slots:object}}
 */
function buildSet(ctx, { namespace, name, shape, textures, prompt, paint, seed, colors, lang, langName }) {
  const set = forms.buildShapeSet({ namespace, name, shape, textures });
  const files = [];

  for (const model of set.models) files.push(write(ctx, model.rel, model.json));
  files.push(write(ctx, set.blockstate.rel, set.blockstate.json));

  const itemRel = `src/main/resources/assets/${namespace}/models/item/${name}.json`;
  const target = itemTarget({ namespace, name, shape });
  if (target) {
    files.push(write(ctx, itemRel, target));
  }

  if (paint) {
    const painted = paintSlots(ctx, { namespace, name, shape, slots: set.slots, prompt, seed, colors });
    files.push(...Object.values(painted));
  }

  if (lang !== false) {
    const label = langName || name;
    files.push(...mergeLang(ctx, namespace, {
      'zh_cn': { [`block.${namespace}.${name}`]: label, [`item.${namespace}.${name}`]: label },
      'en_us': { [`block.${namespace}.${name}`]: label, [`item.${namespace}.${name}`]: label },
    }));
  }

  const missing = forms.checkTextures({
    projectDir: ctx.workspace,
    namespace,
    models: set.models,
  });

  return { files, missing, slots: set.slots, shape };
}

/* ------------------------------------------------------------------ 工具 */

const model = {
  name: 'mc_model',
  description: '生成 Minecraft 模型：物品模型 / 方块模型 / 方块状态 / 整套方块（状态+模型+物品模型+贴图+语言）/ 自定义方块盒模型 / Blockbench 工程。',
  parameters: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['item', 'block', 'blockstate', 'set', 'elements', 'bbmodel'],
        description: 'item=物品模型；block=单个方块模型；blockstate=方块状态；set=一整套（推荐，做一个能放下的方块就用它）；elements=自定义盒子拼的模型；bbmodel=Blockbench 工程',
      },
      namespace: { type: 'string', description: '模组 id，例如 mymod' },
      name: { type: 'string', description: '模型/方块名，例如 ruby' },
      path: { type: 'string', description: '可选：自己指定输出路径（只对 item/block/blockstate/elements 有效）' },
      form: { type: 'string', description: '方块形态，见 shape。老名字，保留兼容' },
      shape: { type: 'string', description: '方块形态：cube_all/cube_bottom_top/cube_column/cube_column_horizontal/orientable/orientable_with_bottom/stairs/slab/fence/wall/pane/cross/tinted_cross/carpet/trapdoor/torch/button/pressure_plate/cactus/rail' },
      handheld: { type: 'boolean', description: '物品模型是否用 item/handheld（工具类）' },
      layers: { type: 'array', items: { type: 'string' }, description: '物品模型的多层贴图（layer0、layer1…）' },
      textures: { type: 'object', description: '贴图槽：如 {"all":"ruby_block"} 或 {"top":"ruby_top","side":"ruby_side"}' },
      paint: { type: 'boolean', description: 'set：顺手把缺的贴图也画出来（本地像素算法，不用 API）' },
      prompt: { type: 'string', description: 'set+paint：画贴图时用的一句话描述' },
      lang: { type: 'boolean', description: 'set：是否写语言词条，默认 true' },
      langName: { type: 'string', description: 'set：语言文件里的显示名，例如「红宝石方块」' },
      boxes: {
        type: 'array',
        description: 'elements：盒子列表 [{from:[x,y,z], to:[x,y,z]}]，坐标 0..16',
        items: {
          type: 'object',
          properties: {
            from: { type: 'array', items: { type: 'number' } },
            to: { type: 'array', items: { type: 'number' } },
          },
        },
      },
      size: { type: 'array', items: { type: 'number' }, description: 'bbmodel：立方体尺寸 [x,y,z]' },
      texture: { type: 'string', description: 'bbmodel/elements：贴图文件名' },
    },
    required: ['kind', 'namespace', 'name'],
  },
  async run(args, ctx) {
    const ns = String(args.namespace || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
    const name = String(args.name || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
    if (!ns || !name) return { ok: false, content: 'namespace 和 name 都必须是小写字母数字下划线' };

    const shapeId = args.shape || args.form || 'cube_all';
    // 形态写错要当场说清楚，而不是抛异常 —— 模型下一轮靠这句话自己改
    if (['set', 'block', 'blockstate'].includes(args.kind) && !forms.SHAPES[shapeId]) {
      return {
        ok: false,
        content: `不认识的形态：${shapeId}。可用的是：${Object.keys(forms.SHAPES).join(' / ')}`,
      };
    }

    if (args.kind === 'set') {
      const out = buildSet(ctx, {
        namespace: ns,
        name,
        shape: shapeId,
        textures: args.textures || {},
        prompt: args.prompt || name,
        paint: !!args.paint,
        seed: args.seed,
        colors: args.colors,
        lang: args.lang,
        langName: args.langName,
      });
      const warn = out.missing.length
        ? `\n注意：这些贴图还没画，进游戏会是黑白格 —— ${out.missing.join(', ')}`
        : '';
      return {
        ok: true,
        content: `生成整套「${name}」（形态 ${shapeId}）：${out.files.length} 个文件\n${out.files.join('\n')}${warn}`,
        meta: {
          kind: 'model', path: out.files[0], files: out.files, slots: out.slots,
          shape: shapeId, missing: out.missing,
        },
      };
    }

    let relPath = args.path;
    let obj;

    if (args.kind === 'item') {
      relPath = relPath || `src/main/resources/assets/${ns}/models/item/${name}.json`;
      obj = itemModel({ namespace: ns, name, texture: args.textures?.layer0, handheld: !!args.handheld, layers: args.layers });
    } else if (args.kind === 'block') {
      relPath = relPath || `src/main/resources/assets/${ns}/models/block/${name}.json`;
      const textures = args.textures && Object.keys(args.textures).length ? args.textures : undefined;
      obj = blockModel({ namespace: ns, name, form: shapeId, textures });
    } else if (args.kind === 'blockstate') {
      relPath = relPath || `src/main/resources/assets/${ns}/blockstates/${name}.json`;
      obj = args.shape && forms.SHAPES[args.shape]
        ? forms.buildShapeSet({ namespace: ns, name, shape: args.shape }).blockstate.json
        : blockState({ namespace: ns, name });
    } else if (args.kind === 'elements') {
      relPath = relPath || `src/main/resources/assets/${ns}/models/block/${name}.json`;
      obj = forms.customModel({
        namespace: ns,
        name,
        boxes: Array.isArray(args.boxes) ? args.boxes : [{ from: [0, 0, 0], to: [16, 16, 16] }],
        texture: args.texture,
      });
    } else if (args.kind === 'bbmodel') {
      relPath = relPath || `${name}.bbmodel`;
      obj = bbmodel({
        name,
        size: Array.isArray(args.size) && args.size.length === 3 ? args.size.map(Number) : [16, 16, 16],
        texture: args.texture || `${name}.png`,
      });
    } else {
      return { ok: false, content: `不认识的 kind：${args.kind}` };
    }

    const written = write(ctx, relPath, obj);
    return {
      ok: true,
      content: `生成 ${written}`,
      meta: { kind: args.kind === 'bbmodel' ? 'model3d' : 'model', path: written },
    };
  },
};

module.exports = {
  tool: model,
  itemModel, blockModel, blockState, bbmodel,
  buildSet, paintSlots, itemTarget, mergeLang,
  SHAPES: forms.SHAPES,
};
