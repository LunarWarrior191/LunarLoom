'use strict';
/**
 * 脚手架矩阵测试。
 *
 *   node scripts/scaffold.js
 *
 * 版本矩阵里有 120 个目标。每个都要能建出一个「结构对、能被检查工具认可」的工程，
 * 但真去编译 120 次不现实（要下载几百 MB）。这里做的是：逐个脚手架 + 静态检查，
 * 抓的是模板层的错误 —— 版本号没插进去、包名没替换、清单 uuid 重复、
 * 某个版本用了它还不存在的写法。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-scaffold-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

async function main() {
  const { ensureDirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const scaffold = require(path.join(ROOT, 'electron/mc/scaffold'));
  const tools = require(path.join(ROOT, 'electron/tools'));

  const all = targets.allWithBedrock();
  check('版本矩阵有足够的条目', all.length >= 100, `${all.length} 个目标`);

  const byLoader = all.reduce((acc, t) => {
    acc[t.loader] = (acc[t.loader] || 0) + 1;
    return acc;
  }, {});
  check('每个加载器都有目标',
    ['fabric', 'forge', 'neoforge', 'bedrock'].every((l) => byLoader[l] > 0),
    Object.entries(byLoader).map(([k, v]) => `${k}:${v}`).join(' '));

  // 全量逐个建：只建文件，不编译
  const problems = [];
  let ok = 0;
  for (const target of all) {
    const modid = 'scantest';
    const dir = path.join(TMP, 'ws', target.id.replace(/[^\w.-]/g, '_'));
    try {
      const out = await scaffold.scaffold({
        dir,
        target,
        modid,
        name: 'Scan Test',
        packageName: `com.example.${modid}`,
      });
      if (!out.files.length) { problems.push(`${target.id}: 没写任何文件`); continue; }
      // 关键文件必须存在
      const must = target.loader === 'bedrock'
        ? ['BP/manifest.json', 'RP/manifest.json']
        : ['build.gradle', 'settings.gradle', 'gradle.properties'];
      const missing = must.filter((f) => !fs.existsSync(path.join(dir, f)));
      if (missing.length) { problems.push(`${target.id}: 缺 ${missing.join(',')}`); continue; }

      // 清单/构建文件里的版本必须真的是这个目标的版本
      if (target.loader !== 'bedrock') {
        const props = fs.readFileSync(path.join(dir, 'gradle.properties'), 'utf8');
        const mc = target.version;
        if (!props.includes(mc)) { problems.push(`${target.id}: gradle.properties 里没有 ${mc}`); continue; }
        const gradle = fs.readFileSync(path.join(dir, 'build.gradle'), 'utf8');
        if (!/plugins\s*\{/.test(gradle)) { problems.push(`${target.id}: build.gradle 没有 plugins 块`); continue; }
      } else {
        const bp = JSON.parse(fs.readFileSync(path.join(dir, 'BP/manifest.json'), 'utf8'));
        const rp = JSON.parse(fs.readFileSync(path.join(dir, 'RP/manifest.json'), 'utf8'));
        if (bp.header.uuid === rp.header.uuid) { problems.push(`${target.id}: BP/RP uuid 相同`); continue; }
      }

      // 包名目录结构要对
      if (target.loader !== 'bedrock' && target.loader !== 'forge') {
        const pkgDir = path.join(dir, 'src/main/java/com/example/scantest');
        if (!fs.existsSync(pkgDir)) { problems.push(`${target.id}: 包目录没建`); continue; }
      }
      ok += 1;
    } catch (err) {
      problems.push(`${target.id}: ${err.message}`);
    }
  }
  check('每个目标都能建出工程骨架', problems.length === 0,
    problems.length ? `${ok}/${all.length}，失败：${problems.slice(0, 6).join('；')}` : `${all.length} 个`);

  /* ---------- 抽四个代表做静态检查 ---------- */
  const samples = [
    targets.get('fabric-1.21.1'),
    targets.get('forge-1.20.1'),
    targets.get('neoforge-1.21.1'),
    targets.BEDROCK,
  ].filter(Boolean);
  check('四个代表目标都在矩阵里', samples.length === 4, samples.map((s) => s.id).join(' '));

  for (const target of samples) {
    const dir = path.join(TMP, 'check', target.id.replace(/[^\w.-]/g, '_'));
    await scaffold.scaffold({ dir, target, modid: 'samplemod', name: 'Sample', packageName: 'com.example.samplemod' });
    const project = {
      id: 'sample',
      name: 'Sample',
      meta: { modid: 'samplemod', loader: target.loader, mc: target.version, java: target.java, pkg: 'com.example.samplemod' },
    };
    const ctx = { workspace: dir, project, config: {}, signal: null, emit: () => {} };
    const res = await tools.execute('mc_check', {}, ctx);
    const errors = (res.meta?.problems || []).filter((p) => p.level === 'error');
    check(`脚手架 ${target.id} 通过静态检查`, errors.length === 0,
      errors.length ? errors.slice(0, 3).map((e) => `${e.where}:${e.message}`).join('；') : String(res.content).split('\n')[0]);
  }

  /* ---------- 同一 modid 的两次脚手架互不干扰 ---------- */
  const a = path.join(TMP, 'iso', 'a');
  const b = path.join(TMP, 'iso', 'b');
  const f = targets.get('fabric-1.21.1');
  await scaffold.scaffold({ dir: a, target: f, modid: 'isoone', name: 'A', packageName: 'com.example.isoone' });
  await scaffold.scaffold({ dir: b, target: f, modid: 'isotwo', name: 'B', packageName: 'com.example.isotwo' });
  const aMod = JSON.parse(fs.readFileSync(path.join(a, 'src/main/resources/fabric.mod.json'), 'utf8'));
  const bMod = JSON.parse(fs.readFileSync(path.join(b, 'src/main/resources/fabric.mod.json'), 'utf8'));
  check('两个工程的 modid 互不串味', aMod.id === 'isoone' && bMod.id === 'isotwo' && aMod.id !== bMod.id,
    `${aMod.id} / ${bMod.id}`);

  /* ---------- readMeta 能把元信息读回来 ---------- */
  const meta = scaffold.readMeta(a);
  check('readMeta 读回 modid 与版本', meta.modid === 'isoone' && meta.loader === 'fabric' && meta.mc === f.version,
    `${meta.modid}/${meta.loader}/${meta.mc}`);

  /* ---------- modid 清洗 ---------- */
  const weird = path.join(TMP, 'weird');
  await scaffold.scaffold({ dir: weird, target: f, modid: 'My Bad Id!', name: 'W', packageName: 'com.example.weird' });
  const weirdMod = JSON.parse(fs.readFileSync(path.join(weird, 'src/main/resources/fabric.mod.json'), 'utf8'));
  check('非法 modid 被清洗成合法值', /^[a-z0-9_]+$/.test(weirdMod.id), weirdMod.id);

  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((x) => `${x.name}${x.extra ? `（${x.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('脚手架测试崩了：', err);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = 2;
});