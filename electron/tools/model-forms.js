'use strict';
/**
 * 方块形态表。
 *
 * 每个形态说三件事：
 *   1. 要写哪些模型文件（models），每个文件用哪个原版 parent、要哪些贴图槽；
 *   2. 方块状态怎么写（state）—— 朝向、朝向+上下、轴线、连接；
 *   3. 贴图槽的默认文件名，好让「一键整套」能自己把贴图画出来。
 *
 * 只收录原版 parent 真实存在的形态：写错 parent 游戏会静默不显示。
 * 注意这是**资源**层：方块状态里的属性必须和你的 Java 方块注册的属性一致，
 * 比如你的方块没有 lit 属性，就别用熔炉那套带 lit 的状态。
 */

const SHAPES = {
  cube_all: {
    name: '六面同图（最常用）',
    models: { '': { parent: 'block/cube_all', slots: ['all'] } },
    state: 'simple',
    slots: ['all'],
  },

  cube_bottom_top: {
    name: '上下与侧面不同（草方块那种）',
    models: { '': { parent: 'block/cube_bottom_top', slots: ['top', 'bottom', 'side'] } },
    state: 'simple',
    slots: ['top', 'bottom', 'side'],
  },

  cube_column: {
    name: '柱子（原木/石英柱，带轴向）',
    models: { '': { parent: 'block/cube_column', slots: ['end', 'side'] } },
    state: 'axis',
    slots: ['end', 'side'],
  },

  cube_column_horizontal: {
    name: '横放的柱子（书架那种）',
    models: { '': { parent: 'block/cube_column_horizontal', slots: ['end', 'side'] } },
    state: 'axis_horizontal',
    slots: ['end', 'side'],
  },

  orientable: {
    name: '有正面（熔炉/箱子）',
    models: { '': { parent: 'block/orientable', slots: ['top', 'front', 'side'] } },
    state: 'facing',
    slots: ['top', 'front', 'side'],
  },

  orientable_with_bottom: {
    name: '有正面也有底面（工作台/发射器）',
    models: { '': { parent: 'block/orientable_with_bottom', slots: ['top', 'bottom', 'front', 'side'] } },
    state: 'facing',
    slots: ['top', 'bottom', 'front', 'side'],
  },

  stairs: {
    name: '台阶（楼梯，朝向 + 上下）',
    models: { '': { parent: 'block/stairs', slots: ['bottom', 'top', 'side'] } },
    state: 'stairs',
    slots: ['bottom', 'top', 'side'],
  },

  slab: {
    name: '半砖（下半 / 上半 / 双层）',
    models: {
      _double: { parent: 'block/cube_all', slots: ['all'] },
      '': { parent: 'block/slab', slots: ['bottom', 'top', 'side'] },
      _top: { parent: 'block/slab_top', slots: ['bottom', 'top', 'side'] },
    },
    state: 'slab',
    slots: ['bottom', 'top', 'side', 'all'],
  },

  fence: {
    name: '栅栏（会互相连接）',
    models: {
      _post: { parent: 'block/fence_post', slots: ['texture'] },
      _side: { parent: 'block/fence_side', slots: ['texture'] },
      _inventory: { parent: 'block/fence_inventory', slots: ['texture'] },
    },
    state: 'fence',
    slots: ['texture'],
  },

  wall: {
    name: '墙（会互相连接、会升高）',
    models: {
      _post: { parent: 'block/template_wall_post', slots: ['wall'] },
      _side: { parent: 'block/template_wall_side', slots: ['wall'] },
      _side_tall: { parent: 'block/template_wall_side_tall', slots: ['wall'] },
      _inventory: { parent: 'block/wall_inventory', slots: ['wall'] },
    },
    state: 'wall',
    slots: ['wall'],
  },

  pane: {
    name: '玻璃板（会连成一片）',
    models: {
      _post: { parent: 'block/template_glass_pane_post', slots: ['pane', 'edge'] },
      _side: { parent: 'block/template_glass_pane_side', slots: ['pane', 'edge'] },
      _side_alt: { parent: 'block/template_glass_pane_side_alt', slots: ['pane', 'edge'] },
      _noside: { parent: 'block/template_glass_pane_noside', slots: ['pane'] },
      _noside_alt: { parent: 'block/template_glass_pane_noside_alt', slots: ['pane'] },
    },
    state: 'pane',
    slots: ['pane', 'edge'],
  },

  cross: {
    name: '十字草（花 / 树苗）',
    models: { '': { parent: 'block/cross', slots: ['cross'] } },
    state: 'simple',
    slots: ['cross'],
  },

  tinted_cross: {
    name: '染色十字草（草 / 蕨，随生物群系变色）',
    models: { '': { parent: 'block/tinted_cross', slots: ['cross'] } },
    state: 'simple',
    slots: ['cross'],
  },

  carpet: {
    name: '地毯（薄薄一片）',
    models: { '': { parent: 'block/carpet', slots: ['wool'] } },
    state: 'simple',
    slots: ['wool'],
  },

  trapdoor: {
    name: '活板门（朝向 / 上下 / 开合）',
    models: {
      _bottom: { parent: 'block/template_trapdoor_bottom', slots: ['texture'] },
      _top: { parent: 'block/template_trapdoor_top', slots: ['texture'] },
      _open: { parent: 'block/template_trapdoor_open', slots: ['texture'] },
    },
    state: 'trapdoor',
    slots: ['texture'],
  },

  torch: {
    name: '火把（贴图建议另配发光）',
    models: { '': { parent: 'block/template_torch', slots: ['torch'] } },
    state: 'simple',
    slots: ['torch'],
  },

  button: {
    name: '按钮（朝向 + 按下）',
    models: {
      '': { parent: 'block/button', slots: ['texture'] },
      _pressed: { parent: 'block/button_pressed', slots: ['texture'] },
      _inventory: { parent: 'block/button_inventory', slots: ['texture'] },
    },
    state: 'button',
    slots: ['texture'],
  },

  pressure_plate: {
    name: '压力板（踩下 / 弹起）',
    models: {
      _up: { parent: 'block/pressure_plate_up', slots: ['texture'] },
      _down: { parent: 'block/pressure_plate_down', slots: ['texture'] },
    },
    state: 'plate',
    slots: ['texture'],
  },

  cactus: {
    name: '仙人掌（自带内缩）',
    models: { '': { parent: 'block/cactus', slots: ['side', 'top', 'bottom'] } },
    state: 'simple',
    slots: ['side', 'top', 'bottom'],
  },

  rail: {
    name: '铁轨（平直）',
    models: { '': { parent: 'block/rail', slots: ['rail'] } },
    state: 'simple',
    slots: ['rail'],
  },
};

/** 槽位 → 默认文件名后缀。 */
const SLOT_SUFFIX = {
  all: '', side: '_side', top: '_top', bottom: '_bottom', end: '_top',
  front: '_front', back: '_back', texture: '', wall: '', pane: '', edge: '_edge',
  cross: '', wool: '', torch: '', rail: '',
};

/** 槽位在「顺手把贴图也画了」时更适合哪种图案。 */
const SLOT_PATTERN = {
  top: 'log_top', end: 'log_top', bottom: 'stone', side: 'log_side',
  front: 'metal', back: 'metal', texture: 'planks', wall: 'stone',
  pane: 'glass', edge: 'stone', cross: 'leaves', wool: 'fabric',
  torch: 'metal', rail: 'metal', all: 'stone',
};

/** 朝向 → y 轴旋转。原版四朝向就是这四个角。 */
const FACING_Y = { north: 0, east: 90, south: 180, west: 270 };

/* ------------------------------------------------------------------ 模型 */

/** 槽位默认文件名：all → ruby_block，side → ruby_block_side。 */
function slotFiles(name, shape) {
  const out = {};
  for (const slot of shape.slots) out[slot] = `${name}${SLOT_SUFFIX[slot] ?? `_${slot}`}`;
  return out;
}

/**
 * 造一整套：模型文件 + 方块状态 + 槽位表。
 *
 * @param {object} o
 * @param {string} o.namespace
 * @param {string} o.name
 * @param {string} o.shape           SHAPES 里的 key
 * @param {object} [o.textures]      槽 → 贴图名；只给一部分时其余按默认名
 */
function buildShapeSet({ namespace, name, shape: shapeId = 'cube_all', textures = {} }) {
  const shape = SHAPES[shapeId];
  if (!shape) throw new Error(`没有这种形态：${shapeId}`);

  const defaults = slotFiles(name, shape);
  const slots = {};
  for (const slot of Object.keys(defaults)) {
    const given = textures[slot];
    slots[slot] = given === undefined || given === '' ? defaults[slot] : String(given);
  }

  const models = [];
  const modelId = {};
  for (const [suffix, def] of Object.entries(shape.models)) {
    const file = `${name}${suffix}`;
    const tex = {};
    for (const slot of def.slots) {
      const value = slots[slot] || defaults[slot];
      tex[slot] = value.includes(':') ? value : `${namespace}:block/${value}`;
    }
    models.push({
      rel: `src/main/resources/assets/${namespace}/models/block/${file}.json`,
      json: { parent: def.parent, textures: tex },
    });
    modelId[suffix] = `${namespace}:block/${file}`;
  }

  return {
    models,
    blockstate: {
      rel: `src/main/resources/assets/${namespace}/blockstates/${name}.json`,
      json: blockstate(shape.state, { modelId }),
    },
    slots,
    shape: shapeId,
  };
}

/* ------------------------------------------------------------------ 方块状态 */

/**
 * 按形态写方块状态。
 *
 * 这些映射是照原版对应方块的 json 来的（朝向→y 旋转、上下→x:180、轴向→x/y）。
 * 少一条在游戏里就是「模型在，但朝向永远朝北」。
 */
function blockstate(kind, { modelId: m }) {
  switch (kind) {
    case 'axis':
      return {
        variants: {
          'axis=y': { model: m[''] },
          'axis=z': { model: m[''], x: 90 },
          'axis=x': { model: m[''], x: 90, y: 90 },
        },
      };

    case 'axis_horizontal':
      return {
        variants: {
          'axis=x': { model: m[''] },
          'axis=z': { model: m[''], y: 90 },
        },
      };

    case 'facing': {
      const variants = {};
      for (const [facing, y] of Object.entries(FACING_Y)) variants[`facing=${facing}`] = { model: m[''], y };
      return { variants };
    }

    case 'stairs': {
      const variants = {};
      for (const [facing, y] of Object.entries(FACING_Y)) {
        variants[`facing=${facing},half=bottom`] = { model: m[''], y };
        variants[`facing=${facing},half=top`] = { model: m[''], x: 180, y, uvlock: true };
      }
      return { variants };
    }

    case 'slab':
      return {
        variants: {
          'type=bottom': { model: m[''] },
          'type=top': { model: m['_top'] },
          'type=double': { model: m['_double'] },
        },
      };

    case 'fence':
      return {
        multipart: [
          { apply: { model: m['_post'] } },
          { when: { north: 'true' }, apply: { model: m['_side'], uvlock: true } },
          { when: { east: 'true' }, apply: { model: m['_side'], y: 90, uvlock: true } },
          { when: { south: 'true' }, apply: { model: m['_side'], y: 180, uvlock: true } },
          { when: { west: 'true' }, apply: { model: m['_side'], y: 270, uvlock: true } },
        ],
      };

    case 'wall':
      return {
        multipart: [
          { apply: { model: m['_post'], uvlock: true } },
          { when: { north: 'low' }, apply: { model: m['_side'], uvlock: true } },
          { when: { east: 'low' }, apply: { model: m['_side'], y: 90, uvlock: true } },
          { when: { south: 'low' }, apply: { model: m['_side'], y: 180, uvlock: true } },
          { when: { west: 'low' }, apply: { model: m['_side'], y: 270, uvlock: true } },
          { when: { north: 'tall' }, apply: { model: m['_side_tall'], uvlock: true } },
          { when: { east: 'tall' }, apply: { model: m['_side_tall'], y: 90, uvlock: true } },
          { when: { south: 'tall' }, apply: { model: m['_side_tall'], y: 180, uvlock: true } },
          { when: { west: 'tall' }, apply: { model: m['_side_tall'], y: 270, uvlock: true } },
        ],
      };

    case 'pane':
      return {
        multipart: [
          { apply: { model: m['_post'] } },
          { when: { north: 'true' }, apply: { model: m['_side'] } },
          { when: { east: 'true' }, apply: { model: m['_side'], y: 90 } },
          { when: { south: 'true' }, apply: { model: m['_side_alt'] } },
          { when: { west: 'true' }, apply: { model: m['_side_alt'], y: 270 } },
          { when: { north: 'false' }, apply: { model: m['_noside'] } },
          { when: { east: 'false' }, apply: { model: m['_noside_alt'], y: 90 } },
          { when: { south: 'false' }, apply: { model: m['_noside'], y: 180 } },
          { when: { west: 'false' }, apply: { model: m['_noside_alt'], y: 270 } },
        ],
      };

    case 'trapdoor': {
      const variants = {};
      for (const [facing, y] of Object.entries(FACING_Y)) {
        variants[`facing=${facing},half=bottom,open=false`] = { model: m['_bottom'], y };
        variants[`facing=${facing},half=top,open=false`] = { model: m['_top'], y };
        variants[`facing=${facing},half=bottom,open=true`] = { model: m['_open'], y };
        variants[`facing=${facing},half=top,open=true`] = { model: m['_open'], y };
      }
      return { variants };
    }

    case 'button': {
      const variants = {};
      for (const [facing, y] of Object.entries(FACING_Y)) {
        variants[`face=floor,facing=${facing},powered=false`] = { model: m[''], y };
        variants[`face=floor,facing=${facing},powered=true`] = { model: m['_pressed'], y };
        variants[`face=wall,facing=${facing},powered=false`] = { model: m[''], y, x: 90 };
        variants[`face=wall,facing=${facing},powered=true`] = { model: m['_pressed'], y, x: 90 };
        variants[`face=ceiling,facing=${facing},powered=false`] = { model: m[''], y, x: 180 };
        variants[`face=ceiling,facing=${facing},powered=true`] = { model: m['_pressed'], y, x: 180 };
      }
      return { variants };
    }

    case 'plate':
      return {
        variants: {
          'powered=false': { model: m['_up'] },
          'powered=true': { model: m['_down'] },
        },
      };

    default:
      return { variants: { '': { model: m[''] } } };
  }
}

/* ------------------------------------------------------------------ 自定义 */

function clampCoord(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-16, Math.min(32, Math.round(n * 100) / 100));
}

/** 每个面的默认 uv：按该面看到的两条轴铺满整张贴图。 */
function uvFor(from, to, face) {
  const [x0, y0, z0] = from;
  const [x1, y1, z1] = to;
  switch (face) {
    case 'up':
    case 'down':
      return [Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1)];
    case 'north':
    case 'south':
      return [Math.min(x0, x1), 16 - Math.max(y0, y1), Math.max(x0, x1), 16 - Math.min(y0, y1)];
    default:
      return [Math.min(z0, z1), 16 - Math.max(y0, y1), Math.max(z0, z1), 16 - Math.min(y0, y1)];
  }
}

/**
 * 自定义模型：由若干盒子拼出来（机器、装饰这类原版 parent 覆盖不到的东西）。
 *
 * cullface 默认**不开** —— 只有整格贴满的面才能剔除邻居面，
 * 半格模型上开 cullface 会直接破洞。
 */
function customModel({ namespace, name, boxes = [], texture = null, cullface = false }) {
  const tex = texture
    ? (texture.includes(':') ? texture : `${namespace}:block/${texture}`)
    : `${namespace}:block/${name}`;
  const elements = [];
  for (const box of boxes) {
    if (!box || !Array.isArray(box.from) || !Array.isArray(box.to)) continue;
    const from = [0, 1, 2].map((i) => clampCoord(box.from[i]));
    const to = [0, 1, 2].map((i) => clampCoord(box.to[i]));
    const faces = {};
    for (const face of ['north', 'east', 'south', 'west', 'up', 'down']) {
      if (box.faces && box.faces[face] === false) continue;
      faces[face] = { uv: uvFor(from, to, face), texture: '#all' };
      if (cullface) faces[face].cullface = face;
    }
    const element = { from, to, faces };
    if (box.rotation) element.rotation = box.rotation;
    elements.push(element);
  }
  const json = { textures: { particle: tex, all: tex }, elements };
  return json;
}

/** 引用检查：模型里引到的贴图是不是真的存在（缺图在游戏里是黑白格）。 */
function checkTextures({ projectDir, namespace, models }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const missing = [];
  const seen = new Set();
  for (const model of models) {
    const textures = model.json?.textures || {};
    for (const value of Object.values(textures)) {
      if (typeof value !== 'string' || value.startsWith('#')) continue;
      const [ns, rest] = value.includes(':') ? value.split(':') : [namespace, value];
      if (ns === 'minecraft' || seen.has(value)) continue;
      seen.add(value);
      const candidates = [
        `src/main/resources/assets/${ns}/textures/${rest}.png`,
        `src/main/resources/assets/${ns}/textures/block/${rest}.png`,
        `src/main/resources/assets/${ns}/textures/item/${rest}.png`,
      ];
      if (!candidates.some((p) => fs.existsSync(path.join(projectDir, p)))) missing.push(value);
    }
  }
  return missing;
}

module.exports = {
  SHAPES, SLOT_SUFFIX, SLOT_PATTERN, FACING_Y,
  buildShapeSet, blockstate, customModel, checkTextures, slotFiles, uvFor, clampCoord,
};
