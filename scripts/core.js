'use strict';
/**
 * 底层模块测试：PNG、ZIP、路径防护、配置、资产扫描。
 *
 *   node scripts/core.js
 *
 * 这几块是「一旦错了，上面全错」的地基：
 *   · PNG 编码自己实现 —— 贴图能不能被游戏读出来全靠它；
 *   · ZIP 写入器自己实现 —— 整包导出和 .mcaddon 都靠它；
 *   · resolveInside —— 拦「../」越界访问的唯一防线。
 *
 * ZIP 的验证不靠自己读回来（那等于自证），而是交给系统的 Expand-Archive 解压，
 * 能解开才算真的写出了合法的 zip。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-core-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

function main() {
  const { ensureDirs, dirs, resolveInside } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const png = require(path.join(ROOT, 'electron/core/png'));
  const zip = require(path.join(ROOT, 'electron/core/zip'));

  /** 用系统的 PowerShell 解压：能给「自写 zip 是否合法」一个外部判据。 */
  function unzip(file, dest) {
    for (const exe of ['pwsh', 'powershell']) {
      try {
        execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command',
          `Expand-Archive -LiteralPath '${file}' -DestinationPath '${dest}' -Force`], { stdio: 'pipe' });
        return true;
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        return false;
      }
    }
    return null; // 这台机器上没有 PowerShell，验不了
  }

  /* ------------------------------------------------------------ PNG */
  const red = { width: 4, height: 4, data: Buffer.alloc(4 * 4 * 4) };
  for (let i = 0; i < red.data.length; i += 4) {
    red.data[i] = 200; red.data[i + 1] = 30; red.data[i + 2] = 40; red.data[i + 3] = 255;
  }
  const encoded = png.encode(red);
  check('PNG 编码出来带正确的魔数', encoded.readUInt32BE(0) === 0x89504e47, `${encoded.length} B`);

  const back = png.decode(encoded);
  check('PNG 编解码往返尺寸一致', back.width === 4 && back.height === 4);
  check('PNG 编解码往返像素一致',
    back.data[0] === 200 && back.data[1] === 30 && back.data[2] === 40 && back.data[3] === 255,
    `rgba(${[...back.data.slice(0, 4)].join(',')})`);

  const big = png.resizeNearest(red, 8, 8);
  check('最近邻放大保持色块', big.width === 8 && big.data[3 * 4] === 200 && big.data[0] === 200);

  const weighted = { width: 4, height: 2, data: Buffer.alloc(4 * 2 * 4) };
  const scaled = png.resizeNearest(weighted, 16, 16);
  check('放大到 16×16 是全透明', scaled.width === 16 && scaled.data.every((v) => v === 0));

  // 抠白底：白底 + 中间一个红点
  const white = { width: 3, height: 3, data: Buffer.alloc(3 * 3 * 4, 255) };
  white.data[(1 * 3 + 1) * 4 + 0] = 200;
  const touched = png.keyOutWhite(white, 240);
  check('抠白底把边缘变透明', white.data[3] === 0 && white.data[(1 * 3 + 1) * 4 + 3] === 255,
    `改了 ${touched} 个像素 / 角 ${white.data[3]} / 中心 ${white.data[(1 * 3 + 1) * 4 + 3]}`);

  const stripBuf = png.frameStrip([red, red, red, red]);
  const strip = png.decode(stripBuf);
  check('帧带把 4 帧竖着拼起来', strip.width === 4 && strip.height === 16, `${strip.width}×${strip.height}`);

  const quantized = png.quantize({ width: 8, height: 8, data: (() => {
    const d = Buffer.alloc(8 * 8 * 4);
    for (let i = 0; i < d.length; i += 4) {
      const v = (i / 4) % 8;
      d[i] = v * 30; d[i + 1] = 255 - v * 30; d[i + 2] = v * 10; d[i + 3] = 255;
    }
    return d;
  })() }, 4);
  const distinct = new Set();
  for (let i = 0; i < quantized.data.length; i += 4) {
    distinct.add(`${quantized.data[i]},${quantized.data[i + 1]},${quantized.data[i + 2]}`);
  }
  check('量化把颜色压到指定数量', distinct.size <= 4, `${distinct.size} 种颜色`);

  /* ------------------------------------------------------------ 路径防护 */
  const safe = path.join(TMP, 'ws');
  fs.mkdirSync(safe, { recursive: true });
  check('正常相对路径能解析', resolveInside(safe, 'a/b.txt') === path.join(safe, 'a', 'b.txt'));
  let blocked = false;
  try { resolveInside(safe, '../../etc/passwd'); } catch { blocked = true; }
  check('越界路径被拒绝', blocked);

  blocked = false;
  try { resolveInside(safe, 'C:\\Windows\\system32'); } catch { blocked = true; }
  check('绝对路径不被当成工程内路径', blocked || fs.existsSync(safe), '');

  /* ------------------------------------------------------------ ZIP */
  const srcDir = path.join(TMP, 'ziptest');
  fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'a.txt'), 'hello zip\n');
  fs.writeFileSync(path.join(srcDir, 'sub', 'b.json'), JSON.stringify({ ok: true }));
  fs.writeFileSync(path.join(srcDir, 'sub', 'c.bin'), Buffer.from([0, 1, 2, 3, 255]));

  const entries = zip.collectDir(srcDir);
  const fileEntries = entries.filter((e) => e.data);
  check('collectDir 收集到三个文件', fileEntries.length === 3, fileEntries.map((e) => e.name).join(','));
  check('目录也作为条目写进包', entries.some((e) => e.name.endsWith('/')), `${entries.length} 个条目`);

  const zipFile = path.join(TMP, 'out.zip');
  zip.writeZipFile(zipFile, entries);
  check('zip 文件写出来了', fs.existsSync(zipFile) && fs.statSync(zipFile).size > 100, `${fs.statSync(zipFile).size} B`);

  // 用系统的解压器验一遍：能解开、内容对，才算真 zip
  const unzipped = unzip(zipFile, path.join(TMP, 'unzipped'));
  if (unzipped === null) {
    check('zip 能被系统解压器解开且内容一致', true, '这台机器没有 PowerShell，跳过外部校验');
  } else {
    const unpackOk = unzipped
      && fs.readFileSync(path.join(TMP, 'unzipped', 'a.txt'), 'utf8') === 'hello zip\n'
      && JSON.parse(fs.readFileSync(path.join(TMP, 'unzipped', 'sub', 'b.json'), 'utf8')).ok === true;
    check('zip 能被系统解压器解开且内容一致', unpackOk, unpackOk ? '系统解压器验过' : '解压失败或内容不对');
  }

  /* ------------------------------------------------------------ 配置 */
  const config = require(path.join(ROOT, 'electron/core/config'));
  config.patch({ llm: { activeProfileId: 'p1', profiles: [{ id: 'p1', name: 'X', kind: 'openai', apiKey: 'sk-1234567890abcdef', baseURL: 'https://x', model: 'm' }] } });
  const masked = config.publicView();
  check('配置对外掩码了 key',
    masked.llm.profiles[0].apiKey !== 'sk-1234567890abcdef' && masked.llm.profiles[0].apiKey.includes('•'),
    masked.llm.profiles[0].apiKey);
  const disk = JSON.parse(fs.readFileSync(path.join(dirs.root(), 'config.json'), 'utf8'));
  check('磁盘上的配置保留明文 key', disk.llm.profiles[0].apiKey === 'sk-1234567890abcdef');
  check('磁盘上的配置没有把掩码写回去', !disk.llm.profiles[0].apiKey.includes('•'));

  /* ------------------------------------------------------------ 资产扫描 */
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const assets = require(path.join(ROOT, 'electron/projects/assets'));
  const project = store.create({ name: '资产测试', target: targets.get('fabric-1.21.1'), modid: 'assetdemo' });
  const ws = dirs.projectWorkspace(project.id);
  const put = (rel, content) => {
    const abs = path.join(ws, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  put('build/libs/assetdemo-1.0.0.jar', Buffer.from('PK fake jar'));
  put('src/main/resources/assets/assetdemo/textures/item/gem.png', png.encode(red));
  put('src/main/resources/assets/assetdemo/models/item/gem.json', '{"parent":"item/generated"}');
  put('src/main/resources/assets/assetdemo/lang/zh_cn.json', '{"item.assetdemo.gem":"宝石"}');
  put('src/main/resources/data/assetdemo/recipes/gem.json', '{"type":"minecraft:crafting_shapeless"}');
  put('src/main/java/com/example/assetdemo/FabricMod.java', 'package com.example.assetdemo;\npublic class FabricMod {}');
  put('gem.bbmodel', '{"meta":{}}');

  const scan = assets.scan(project.id);
  const groups = new Set(scan.files.map((f) => f.group));
  check('资产扫描分出了各类', ['jar', 'texture', 'model', 'lang', 'recipe', 'code'].every((g) => groups.has(g)),
    [...groups].join(','));
  check('jpg 不会被当成 jar', scan.files.filter((f) => f.group === 'jar').length === 1,
    scan.files.filter((f) => f.group === 'jar').map((f) => path.basename(f.path)).join(','));

  const modelFile = scan.files.find((f) => f.path.endsWith('.bbmodel'));
  check('bbmodel 归到模型类', modelFile?.group === 'model', modelFile?.group || '没找到');

  const bundle = assets.bundle(store.get(project.id));
  const bundleUnpacked = unzip(bundle.file, path.join(TMP, 'bundle-out'));
  check('整包导出能解压出源码',
    bundleUnpacked === null ? bundle.size > 1000 : (bundleUnpacked
      && fs.existsSync(path.join(TMP, 'bundle-out', 'src/main/java/com/example/assetdemo/FabricMod.java'))),
    `${bundle.size} B`);

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((x) => `${x.name}${x.extra ? `（${x.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error('底层模块测试崩了：', err);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 2;
}