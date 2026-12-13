'use strict';
/**
 * 基岩版附加包模板（.mcaddon = 行为包 + 资源包 两个 zip）。
 *
 * 基岩版不需要编译，产物就是两个清单文件夹打成的包。这里按 1.21+ 的清单格式生成：
 *   BP/ 行为包（方块、物品、配方、脚本）
 *   RP/ 资源包（贴图、模型、语言）
 * 双击 .mcaddon 就能导入。
 */
const { sanitizeModId, uuidFrom, displayName } = require('./common');

async function plan(ctx) {
  const modid = sanitizeModId(ctx.modid, 'mcaddon');
  const name = displayName(ctx);
  const files = [];

  const bpUuid = uuidFrom(`${modid}-bp-header`);
  const bpModuleUuid = uuidFrom(`${modid}-bp-module`);
  const rpUuid = uuidFrom(`${modid}-rp-header`);
  const rpModuleUuid = uuidFrom(`${modid}-rp-module`);

  const header = (uuid, title, desc) => ({
    format_version: 2,
    header: {
      name: title,
      description: desc,
      uuid,
      version: [1, 0, 0],
      min_engine_version: [1, 21, 0],
    },
    modules: [],
    metadata: { authors: (ctx.authors || ['LunarLoom']).join(', '), license: 'MIT' },
  });

  const bpManifest = header(bpUuid, `${name} BP`, ctx.description || '行为包');
  bpManifest.modules = [{ type: 'data', uuid: bpModuleUuid, version: [1, 0, 0] }];

  const rpManifest = header(rpUuid, `${name} RP`, ctx.description || '资源包');
  rpManifest.modules = [{ type: 'resources', uuid: rpModuleUuid, version: [1, 0, 0] }];

  files.push({ path: 'BP/manifest.json', content: `${JSON.stringify(bpManifest, null, 2)}\n` });
  files.push({ path: 'RP/manifest.json', content: `${JSON.stringify(rpManifest, null, 2)}\n` });
  files.push({ path: 'RP/pack_icon.png', content: null, binary: 'pack-icon' });
  files.push({ path: 'BP/pack_icon.png', content: null, binary: 'pack-icon' });
  files.push({
    path: 'BP/texts/languages.json',
    content: `${JSON.stringify(['en_US', 'zh_CN'], null, 2)}\n`,
  });
  files.push({
    path: 'BP/texts/en_US.lang',
    content: `pack.name=${name}\npack.description=${ctx.description || 'Made with LunarLoom'}\n`,
  });
  files.push({
    path: 'BP/texts/zh_CN.lang',
    content: `pack.name=${name}\npack.description=${ctx.description || '由 LunarLoom 制作'}\n`,
  });
  files.push({
    path: 'RP/texts/languages.json',
    content: `${JSON.stringify(['en_US', 'zh_CN'], null, 2)}\n`,
  });
  files.push({
    path: 'RP/texts/en_US.lang',
    content: `pack.name=${name} RP\npack.description=Resources for ${name}\n`,
  });
  files.push({
    path: 'RP/texts/zh_CN.lang',
    content: `pack.name=${name} 资源包\npack.description=${name} 的贴图与模型\n`,
  });

  // 依赖关系：资源包挂在行为包上，导入时一起生效
  rpManifest.dependencies = [{ uuid: bpUuid, version: [1, 0, 0] }];
  files[1] = { path: 'RP/manifest.json', content: `${JSON.stringify(rpManifest, null, 2)}\n` };

  files.push({
    path: 'README.md',
    content: `# ${name}

基岩版附加包。构建后得到 \`${modid}.mcaddon\`，双击即可导入 Minecraft。

- \`BP/\` 行为包：方块、物品、配方、脚本
- \`RP/\` 资源包：贴图、模型、语言

改完在 LunarLoom 里点「编译」，会自动打成一个 .mcaddon。
`,
  });

  return {
    files,
    meta: {
      modid, loader: 'bedrock', mc: 'bedrock', java: 0,
      entryFile: 'BP/manifest.json',
      bedrock: { bpUuid, rpUuid, name },
    },
  };
}

module.exports = { plan, loader: 'bedrock' };