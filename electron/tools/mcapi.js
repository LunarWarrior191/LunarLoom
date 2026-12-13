'use strict';
/**
 * 资料工具 mc_api。
 *
 * 网站上它背后是站方维护的知识库；桌面版把这部分知识直接塞进程序：
 * 版本矩阵、常用原版物品/方块 ID、声音 ID、配方类型、各加载器的注册入口写法。
 * 全是死数据，不需要联网，也不花 token 去现查。
 */
const targets = require('../mc/targets');

const VANILLA_ITEMS = `apple baked_potato beef beetroot beetroot_soup blaze_powder blaze_rod bone bone_meal book bowl bread brick charcoal cheese coal copper_ingot diamond diamond_axe diamond_boots diamond_chestplate diamond_helmet diamond_hoe diamond_horse_armor diamond_leggings diamond_pickaxe diamond_shovel dragon_breath egg emerald emerald_axe emerald_boots emerald_chestplate emerald_helmet emerald_hoe emerald_leggings emerald_pickaxe emerald_shovel ender_eye ender_pearl feather fermented_spider_eye flint flint_and_steel ghast_tear glass_bottle glow_ink_sac glowstone_dust gold_ingot gold_nugget golden_apple golden_axe golden_boots golden_carrot golden_chestplate golden_helmet golden_hoe golden_leggings golden_pickaxe golden_shovel gunpowder heart_of_the_sea honey_bottle ink_sac iron_ingot iron_nugget lapis_lazuli leather magma_cream melon_slice milk_bucket mushroom_stew nether_star netherite_ingot netherite_scrap phantom_membrane poison_burnt potato prismarine_crystals prismarine_shard pumpkin_pie rabbit_foot rabbit_hide redstone rot_spider_eye saddle salmon shears slime_ball snowball spider_eye stick string sugar sugar_cane sweet_berries totem_of_undying tropical_fish turtle_egg wheat wheat_seeds wood_pickaxe wooden_axe wooden_hoe wooden_shovel`.split(' ');

const VANILLA_BLOCKS = `acacia_log acacia_planks amethyst_block ancient_debris andesite barrel basalt beacon bee_nest bedrock bell birch_log birch_planks blackstone blast_furnace bone_block bookshelf brewing_stand brick_stairs bricks brown_mushroom_block cactus campfire cartography_table cauldron chest chiseled_stone_bricks clay coal_block coal_ore cobblestone composter copper_block copper_ore crafting_table crimson_planks crying_obsidian cut_copper dark_oak_log dark_oak_planks deepslate diamond_block diamond_ore diorite dirt dispenser dropper emerald_block emerald_ore enchanting_table end_stone farmland furnace glass glass_pane glowstone granite grass_block gravel hay_block honey_block hopper ice iron_block iron_ore jack_o_lantern jukebox jungle_log jungle_planks ladder lantern lapis_block lava lectern lever lodestone magma_block melon mossy_cobblestone nether_gold_ore nether_portal nether_quartz_ore netherite_block note_block oak_leaves oak_log oak_planks obsidian ochre_froglight packed_ice podzol polished_andesite polished_diorite polished_granite polished_deepslate prismarine pumpkin quartz_block red_sand redstone_block redstone_lamp redstone_ore sandstone sea_lantern shulker_box slime_block smooth_stone snow_block soul_campfire soul_lantern spawner sponge spruce_log spruce_planks stone stone_bricks stripped_oak_log structure_block target terracotta tnt torch trapdoor tuff warped_planks water weathered_cut_copper wheat`.split(' ');

const SOUNDS = `ambient.cave block.anvil.land block.bell.use block.brewing_stand.brew block.chest.open block.enchantment_table.use block.fire.ambient block.glass.break block.grindstone.use block.lantern.break block.note_block.bell block.lava.pop entity.arrow.shoot entity.blaze.shoot entity.creeper.primed entity.dragon.growl entity.enderman.teleport entity.experience_orb.pickup entity.firework_rocket.blast entity.ghast.scream entity.player.hurt entity.player.levelup entity.skeleton.shoot entity.slime.squish entity.witch.throw entity.zombie.ambient item.trident.throw random.explode ui.button.click ui.toast.challenge_complete`.split(' ');

function list(arr, n = 400) {
  return arr.slice(0, n).join(',');
}

/** 模型经常不按 enum 传，把一句自由文本猜成一个 query。 */
const Q = new Set(['targets', 'target_info', 'items', 'blocks', 'sounds', 'recipe_types', 'loader_patterns', 'java']);

function guessQuery(raw, value) {
  const s = `${raw} ${value}`.toLowerCase();
  const known = [...Q];
  const exact = known.find((k) => s.includes(k));
  if (exact) return { query: exact, value: value || '' };
  if (/配方|recipe/.test(s)) return { query: 'recipe_types', value: '' };
  if (/注册|入口|怎么写|pattern/.test(s)) return { query: 'loader_patterns', value: '' };
  if (/声音|音效|sound/.test(s)) return { query: 'sounds', value: value || '' };
  if (/物品|item/.test(s) && !/方块|block/.test(s)) return { query: 'items', value: value || '' };
  if (/方块|block/.test(s)) return { query: 'blocks', value: value || '' };
  // 「1.21.1 fabric」这种：直接当成目标来查
  const target = targets.allWithBedrock().find((t) => s.includes(t.version.toLowerCase()) && (!t.loader || s.includes(t.loader)))
    || targets.get(String(raw).trim())
    || targets.get(String(value).trim());
  if (target) return { query: 'target_info', value: target.id };
  if (/版本|jdk|java|target/.test(s)) return { query: 'targets', value: '' };
  return null;
}

const api = {
  name: 'mc_api',
  description: '查 Minecraft 资料：可选版本与加载器、原版物品/方块/声音 ID、配方类型、各加载器注册写法。写代码前拿不准 ID 就查这里，别猜。',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        enum: ['targets', 'target_info', 'items', 'blocks', 'sounds', 'recipe_types', 'loader_patterns', 'java'],
        description: '查什么',
      },
      value: { type: 'string', description: '配合 query 用：目标 id、版本号、关键词' },
    },
    required: ['query'],
  },
  async run(args, ctx) {
    let q = args.query;
    let value = String(args.value || '').toLowerCase();

    // 模型给了个不像 query 的东西（比如直接问「1.21.1 fabric 怎么写」），先猜一下
    if (!Q.has(q)) {
      const guessed = guessQuery(String(q || ''), value);
      if (!guessed) {
        return {
          ok: false,
          content: `不认识这个 query。可用的有：${[...Q].join(' / ')}${value ? `（value=${value}）` : ''}`,
        };
      }
      q = guessed.query;
      value = (guessed.value || '').toLowerCase();
    }

    if (q === 'targets') {
      const families = targets.families();
      const lines = families.map((f) => `${f.family}（JDK ${f.java}）：${f.loaders.map((l) => l.loader).join(' / ')}`);
      return { ok: true, content: `可选版本（新→旧）：\n${lines.join('\n')}` };
    }

    if (q === 'target_info') {
      const t = targets.get(value) || targets.allWithBedrock().find((x) => x.family === value) || null;
      if (!t) return { ok: false, content: `没有这个目标：${value}` };
      return { ok: true, content: JSON.stringify(t, null, 2) };
    }

    if (q === 'items') {
      const hits = value ? VANILLA_ITEMS.filter((x) => x.includes(value)) : VANILLA_ITEMS;
      return { ok: true, content: `原版物品 id（${hits.length} 个）：\n${list(hits)}` };
    }

    if (q === 'blocks') {
      const hits = value ? VANILLA_BLOCKS.filter((x) => x.includes(value)) : VANILLA_BLOCKS;
      return { ok: true, content: `原版方块 id（${hits.length} 个）：\n${list(hits)}` };
    }

    if (q === 'sounds') {
      const hits = value ? SOUNDS.filter((x) => x.includes(value)) : SOUNDS;
      return { ok: true, content: `常用声音事件：\n${list(hits)}` };
    }

    if (q === 'recipe_types') {
      return {
        ok: true,
        content: [
          'minecraft:crafting_shaped —— pattern + key + result',
          'minecraft:crafting_shapeless —— ingredients[] + result',
          'minecraft:smelting —— ingredient + result + experience + cookingtime',
          'minecraft:blasting / smoking / campfire_cooking —— 同上',
          'minecraft:stonecutting —— ingredient + result + count',
          'minecraft:smithing_transform —— template + base + addition + result',
          'minecraft:brewing —— 药水（1.21 起是数据驱动）',
        ].join('\n'),
      };
    }

    if (q === 'loader_patterns') {
      const loader = ctx.project?.meta?.loader || 'fabric';
      const mc = ctx.project?.meta?.mc || '1.21.1';
      const table = {
        fabric: `Fabric（${mc}）注册：
- 物品：Registry.register(Registries.ITEM, Identifier.of(MOD_ID, "ruby"), new Item(new Item.Settings()))
- 方块：Registry.register(Registries.BLOCK, id, new Block(AbstractBlock.Settings.create()))
- 物品组：Registry.register(Registries.ITEM_GROUP, id, FabricItemGroup.builder()...)
- 入口：implements ModInitializer#onInitialize；客户端 implements ClientModInitializer
- 1.21 起 Identifier.of(namespace, path)（旧的 new Identifier 已弃用）`,
        forge: `Forge（${mc}）注册（DeferredRegister）：
- public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(ForgeRegistries.ITEMS, MODID);
- ITEMS.register("ruby", () -> new Item(new Item.Properties()));
- 在构造函数里：ITEMS.register(modEventBus)
- 1.20.5+ 用 Item.Properties / Holder 的写法，注意 register 的泛型`,
        neoforge: `NeoForge（${mc}）注册：
- public static final DeferredRegister.Items ITEMS = DeferredRegister.createItems(MODID);
- public static final DeferredRegister.Blocks BLOCKS = DeferredRegister.createBlocks(MODID);
- ITEMS.registerSimpleItem("ruby", new Item.Properties())
- 构造函数里把注册表挂到 IEventBus`,
        bedrock: `基岩版附加包：
- 行为包 blocks/*.json 定义自定义方块（format_version 1.21+）
- items/*.json 定义自定义物品
- 资源包 textures/ + models/ 对应显示
- 语言在 texts/*.lang`,
      };
      return { ok: true, content: table[loader] || table.fabric };
    }

    if (q === 'java') {
      const t = targets.get(value) || null;
      return { ok: true, content: t ? `目标 ${t.id} 需要 JDK ${t.java}` : '给 value 传一个目标 id（如 fabric-1.21.1）' };
    }

    return { ok: false, content: `不认识的 query：${q}。可用的有：${[...Q].join(' / ')}` };
  },
};

module.exports = { tool: api };