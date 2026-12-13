'use strict';
/**
 * 建模测试：形态表 + 一整套生成。
 *
 *   node scripts/model.js
 *
 * 盯的是「这几份文件凑起来，游戏认不认」：
 *   · 每个形态都有 parent（原版模型名不能写错）、有贴图槽、有方块状态；
 *   · 朝向/轴向/上下这些旋转对不对（错了就是朝向永远朝北）；
 *   · 一整套里的文件真的写出来了、数量对、路径在标准位置；
 *   · 缺贴图时能报出来（不报的话进游戏就是黑白格）；
 *   · 自定义盒子模型不带 parent:null（那会让整个模型失效）。
 *
 * 不碰用户数据：工作区在系统临时目录，用完删掉。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-model-'));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

/** 原版真实存在的 parent（写错游戏直接不显示，所以拿它当白名单）。 */
const VANILLA_PARENTS = new Set([
  'block/cube_all', 'block/cube_bottom_top', 'block/cube_column', 'block/cube_column_horizontal',
  'block/orientable', 'block/orientable_with_bottom',
  'block/stairs', 'block/slab', 'block/slab_top',
  'block/fence_post', 'block/fence_side', 'block/fence_inventory',
  'block/template_wall_post', 'block/template_wall_side', 'block/template_wall_side_tall', 'block/wall_inventory',
  'block/template_glass_pane_post', 'block/template_glass_pane_side', 'block/template_glass_pane_side_alt',
  'block/template_glass_pane_noside', 'block/template_glass_pane_noside_alt',
  'block/cross', 'block/tinted_cross', 'block/carpet',
  'block/template_trapdoor_bottom', 'block/template_trapdoor_top', 'block/template_trapdoor_open',
  'block/template_torch', 'block/button', 'block/button_pressed', 'block/button_inventory',
  'block/pressure_plate_up', 'block/pressure_plate_down', 'block/cactus', 'block/rail',
]);

async function main() {
  const forms = require(path.join(ROOT, 'electron/tools/model-forms'));
  const { tool } = require(path.join(ROOT, 'electron/tools/model'));

  const ctx = {
    workspace: TMP,
    config: {},
    signal: new AbortController().signal,
    emit: () => {},
  };

  /* ---------------------------------------------------------- 形态表 */
  const ids = Object.keys(forms.SHAPES);
  check(`形态表里有 ${ids.length} 种形态`, ids.length >= 18, ids.join(','));

  let parentsOk = true;
  let slotsOk = true;
  let stateOk = true;
  const bad = [];
  for (const id of ids) {
    const set = forms.buildShapeSet({ namespace: 'rubymod', name: 'ruby', shape: id });
    for (const model of set.models) {
      if (!model.json.parent || !VANILLA_PARENTS.has(model.json.parent)) {
        parentsOk = false;
        bad.push(`${id}:${model.json.parent}`);
      }
      if (!model.json.textures || !Object.keys(model.json.textures).length) {
        slotsOk = false;
        bad.push(`${id}:无贴图`);
      }
    }
    const state = set.blockstate.json;
    if (!state.variants && !state.multipart) {
      stateOk = false;
      bad.push(`${id}:状态空`);
    }
  }
  check('每个模型的 parent 都是原版真实存在的', parentsOk, bad.join(','));
  check('每个模型都带贴图槽', slotsOk);
  check('每个形态都有方块状态（variants 或 multipart）', stateOk);

  /* ---------------------------------------------------------- 旋转 */
  const axis = forms.buildShapeSet({ namespace: 'm', name: 'log', shape: 'cube_column' }).blockstate.json;
  check('柱子有 y / z / x 三种轴向', Object.keys(axis.variants).join(',') === 'axis=y,axis=z,axis=x', Object.keys(axis.variants).join(','));
  check('柱子轴向 z 绕 x 转 90°', axis.variants['axis=z'].x === 90);
  check('柱子轴向 x 是 x:90 + y:90', axis.variants['axis=x'].x === 90 && axis.variants['axis=x'].y === 90);

  const facing = forms.buildShapeSet({ namespace: 'm', name: 'furnace', shape: 'orientable' }).blockstate.json;
  const ys = ['north', 'east', 'south', 'west'].map((f) => facing.variants[`facing=${f}`]?.y);
  check('有正面的方块四个朝向齐全', ys.every((y) => y !== undefined), ys.join(','));
  check('朝向对了旋转就对了（北0 / 东90 / 南180 / 西270）', ys.join(',') === '0,90,180,270', ys.join(','));

  const stairs = forms.buildShapeSet({ namespace: 'm', name: 'st', shape: 'stairs' }).blockstate.json;
  check('楼梯有 8 个变体（4 朝向 × 上下）', Object.keys(stairs.variants).length === 8, String(Object.keys(stairs.variants).length));
  check('楼梯上半 = 模型上下翻（x:180 + uvlock）',
    stairs.variants['facing=north,half=top'].x === 180 && stairs.variants['facing=north,half=top'].uvlock === true);

  const slab = forms.buildShapeSet({ namespace: 'm', name: 'sl', shape: 'slab' }).blockstate.json;
  check('半砖三种状态齐全（下/上/双层）', Object.keys(slab.variants).join(',') === 'type=bottom,type=top,type=double', Object.keys(slab.variants).join(','));
  check('双层指向整块模型', /_double$/.test(slab.variants['type=double'].model), slab.variants['type=double'].model);

  const fence = forms.buildShapeSet({ namespace: 'm', name: 'fe', shape: 'fence' }).blockstate.json;
  check('栅栏用 multipart（会互相连接）', Array.isArray(fence.multipart) && fence.multipart.length === 5, String(fence.multipart?.length));
  check('栅栏四个方向都有连接规则',
    ['north', 'east', 'south', 'west'].every((d) => fence.multipart.some((r) => r.when && r.when[d] === 'true')));

  const pane = forms.buildShapeSet({ namespace: 'm', name: 'pa', shape: 'pane' }).blockstate.json;
  check('玻璃板连接与断开都有规则', pane.multipart.filter((r) => r.when).length === 8, String(pane.multipart.length));

  /* ---------------------------------------------------------- 槽位命名 */
  const bbt = forms.buildShapeSet({ namespace: 'm', name: 'grass', shape: 'cube_bottom_top' });
  check('上下不同：槽位自动叫 _top / _bottom / _side',
    bbt.slots.top === 'grass_top' && bbt.slots.bottom === 'grass_bottom' && bbt.slots.side === 'grass_side',
    JSON.stringify(bbt.slots));

  const manual = forms.buildShapeSet({ namespace: 'm', name: 'stone', shape: 'cube_all', textures: { all: 'polished_stone' } });
  check('手动指定的贴图名会被用上', manual.models[0].json.textures.all === 'm:block/polished_stone', manual.models[0].json.textures.all);

  const cross = forms.buildShapeSet({ namespace: 'm', name: 'flower', shape: 'cross' }).models[0].json;
  check('十字草的 parent 是 block/cross', cross.parent === 'block/cross');

  /* ---------------------------------------------------------- 整套生成 */
  const whole = await tool.run({
    kind: 'set', namespace: 'rubymod', name: 'ruby_block', shape: 'cube_all',
    paint: true, prompt: '红宝石方块', langName: '红宝石方块',
  }, ctx);
  check('整套生成成功', whole.ok, String(whole.content).split('\n')[0]);
  const files = whole.meta.files || [];
  check('整套写出了模型+状态+物品模型+贴图+语言', files.length >= 5, `${files.length} 个文件`);
  check('有一个 blockstates 文件', files.some((f) => f.includes('/blockstates/ruby_block.json')));
  check('有一个方块模型', files.some((f) => f.includes('/models/block/ruby_block.json')));
  check('有一个物品模型', files.some((f) => f.includes('/models/item/ruby_block.json')));
  check('顺手画了贴图', files.some((f) => f.includes('/textures/block/ruby_block.png')));
  check('写了中英两份语言', files.some((f) => f.includes('lang/zh_cn.json')) && files.some((f) => f.includes('lang/en_us.json')));
  check('没有缺图警告（贴图都画了）', (whole.meta.missing || []).length === 0, (whole.meta.missing || []).join(','));

  const stateFile = path.join(TMP, 'src/main/resources/assets/rubymod/blockstates/ruby_block.json');
  check('方块状态真的落盘了', fs.existsSync(stateFile));
  check('方块状态指向本模组的模型', /rubymod:block\/ruby_block/.test(fs.readFileSync(stateFile, 'utf8')));

  const pngFile = path.join(TMP, 'src/main/resources/assets/rubymod/textures/block/ruby_block.png');
  const b1 = fs.existsSync(pngFile) ? fs.readFileSync(pngFile) : null;
  check('贴图是合法的 16×16 PNG', !!b1 && b1.readUInt32BE(16) === 16, b1 ? `${b1.readUInt32BE(16)}×${b1.readUInt32BE(20)}` : '没写出来');

  const langFile = path.join(TMP, 'src/main/resources/assets/rubymod/lang/zh_cn.json');
  const lang = fs.existsSync(langFile) ? JSON.parse(fs.readFileSync(langFile, 'utf8')) : {};
  check('语言词条写成了 block.rubymod.ruby_block', lang['block.rubymod.ruby_block'] === '红宝石方块', lang['block.rubymod.ruby_block']);

  /* ---------------------------------------------------------- 缺图检查 */
  const noPaint = await tool.run({
    kind: 'set', namespace: 'rubymod', name: 'mystery_block', shape: 'cube_bottom_top',
  }, ctx);
  check('没画贴图时把缺的贴图报出来',
    (noPaint.meta.missing || []).length >= 2,
    (noPaint.meta.missing || []).join(','));

  /* ---------------------------------------------------------- 台阶整套 */
  const stairsSet = await tool.run({ kind: 'set', namespace: 'rubymod', name: 'ruby_stairs', shape: 'stairs', lang: false }, ctx);
  const stairFiles = stairsSet.meta.files || [];
  check('台阶整套：物品模型指向台阶自己', stairFiles.some((f) => f.includes('/models/item/ruby_stairs.json')));
  const stairItem = JSON.parse(fs.readFileSync(path.join(TMP, 'src/main/resources/assets/rubymod/models/item/ruby_stairs.json'), 'utf8'));
  check('台阶物品模型不是整块立方体', stairItem.parent === 'rubymod:block/ruby_stairs', stairItem.parent);

  /* ---------------------------------------------------------- 自定义盒子 */
  const elements = await tool.run({
    kind: 'elements', namespace: 'rubymod', name: 'machine', texture: 'machine_side',
    boxes: [
      { from: [0, 0, 0], to: [16, 8, 16] },
      { from: [4, 8, 4], to: [12, 14, 12] },
    ],
  }, ctx);
  check('自定义盒子模型生成成功', elements.ok);
  const custom = JSON.parse(fs.readFileSync(path.join(TMP, 'src/main/resources/assets/rubymod/models/block/machine.json'), 'utf8'));
  check('自定义模型有两个盒子', custom.elements.length === 2, String(custom.elements.length));
  check('自定义模型没有万恶的 parent:null', !('parent' in custom), JSON.stringify(custom.parent));
  check('每个面都有 uv 和贴图引用',
    custom.elements.every((e) => Object.values(e.faces).every((f) => Array.isArray(f.uv) && f.texture === '#all')));
  check('默认不开 cullface（半格模型开了会破洞）',
    custom.elements.every((e) => Object.values(e.faces).every((f) => f.cullface === undefined)));

  /* ---------------------------------------------------------- 名字清洗 */
  const dirty = await tool.run({ kind: 'item', namespace: 'Ruby Mod!', name: 'Ruby Sword!' }, ctx);
  check('模组名/名字里的非法字符被清洗', dirty.ok && /rubymod\/models\/item\/rubysword\.json/.test(dirty.meta.path), dirty.meta.path);

  /* ---------------------------------------------------------- 报错 */
  const badShape = await tool.run({ kind: 'set', namespace: 'm', name: 'x', shape: 'nothing_here' }, ctx);
  check('不认识的形态给人话报错', !badShape.ok && /不认识的形态/.test(badShape.content), badShape.content.slice(0, 30));

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((f) => f.name).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('建模测试炸了：', err);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 2;
});
