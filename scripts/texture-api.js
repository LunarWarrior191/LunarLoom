'use strict';
/**
 * 贴图工具的生图分支（mc_texture）。
 *
 *   node scripts/texture-api.js
 *
 * 没配生图接口时 mc_texture 走本地像素算法 —— 那条路 e2e 已经覆盖了。
 * 这里测的是**配了接口**的那条：起一个假生图服务，看它是不是真的
 *   1) 按 OpenAI Images 的格式把 prompt 发出去；
 *   2) 拿回 base64 之后裁方、缩到目标尺寸、抠白底、减色；
 *   3) 接口挂了能退回本地算法，而且给用户一句人话。
 * 顺带覆盖自定义 HTTP 接口（中转站/自建网关那种）的取值路径。
 */
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunar-tex-'));
process.env.LUNAR_DATA_DIR = path.join(TMP, 'data');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
}

function chrome({ width = 64, height = 64, white = true } = {}) {
  const png = require(path.join(ROOT, 'electron/core/png'));
  const img = { width, height, data: Buffer.alloc(width * height * 4) };
  for (let i = 0; i < img.data.length; i += 4) {
    if (white) {
      img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255; img.data[i + 3] = 255;
    }
  }
  // 中间一块红：抠白底之后应该只剩这一块
  for (let y = height / 4; y < (height * 3) / 4; y += 1) {
    for (let x = width / 4; x < (width * 3) / 4; x += 1) {
      const i = (y * width + x) * 4;
      img.data[i] = 200; img.data[i + 1] = 20; img.data[i + 2] = 40; img.data[i + 3] = 255;
    }
  }
  return png.encode(img);
}

async function main() {
  const { ensureDirs, dirs } = require(path.join(ROOT, 'electron/core/paths'));
  ensureDirs();
  const config = require(path.join(ROOT, 'electron/core/config'));
  const store = require(path.join(ROOT, 'electron/projects/store'));
  const targets = require(path.join(ROOT, 'electron/mc/targets'));
  const tools = require(path.join(ROOT, 'electron/tools'));
  const png = require(path.join(ROOT, 'electron/core/png'));

  /* ---------------------------------------------------------- 假生图服务 */
  const seen = [];
  let mode = 'ok';
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    seen.push({ url: req.url, body: raw, headers: req.headers, method: req.method });

    if (mode === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '上游画图服务睡着了' } }));
      return;
    }
    if (req.url.includes('/custom')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      // 自定义接口：图片藏在嵌套的 result.images[0]
      res.end(JSON.stringify({ result: { images: [chrome().toString('base64')] } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ b64_json: chrome().toString('base64') }] }));
  });
  await new Promise((r) => server.listen(8831, '127.0.0.1', r));
  const base = 'http://127.0.0.1:8831';

  const project = store.create({ name: '贴图测试', target: targets.get('fabric-1.21.1'), modid: 'textest' });
  const ws = dirs.projectWorkspace(project.id);
  const ctx = {
    workspace: ws,
    project: store.get(project.id),
    config: null,
    signal: null,
    emit: () => {},
  };
  const run = async (args, events = []) => {
    ctx.config = config.get();
    ctx.emit = (e) => events.push(e);
    return tools.execute('mc_texture', args, ctx);
  };

  /* ---------------------------------------------------------- OpenAI 兼容 */
  config.patch({
    image: {
      enabled: true, kind: 'openai', baseURL: `${base}/v1`, apiKey: 'img-key', model: 'gpt-image-1', size: '1024x1024',
    },
  });
  let events = [];
  let out = await run({ path: 'src/main/resources/assets/textest/textures/item/ruby.png', prompt: '一颗红宝石', kind: 'item', size: 16 }, events);
  check('生图接口出图并落盘', out.ok && fs.existsSync(path.join(ws, 'src/main/resources/assets/textest/textures/item/ruby.png')),
    String(out.content).split('\n')[0]);
  check('结果标注了来源是生图接口', /openai/i.test(String(out.content)), String(out.content).split('\n').join(' / '));

  const req = seen[seen.length - 1];
  check('请求打到 /images/generations', /\/v1\/images\/generations$/.test(req.url), req.url);
  check('请求带了鉴权头', /Bearer img-key/.test(req.headers.authorization || ''), req.headers.authorization || '无');
  const sent = JSON.parse(req.body || '{}');
  check('提示词被补成了像素画语境', /pixel art/.test(sent.prompt || ''), (sent.prompt || '').slice(0, 40));
  check('请求里带上了尺寸与模型', sent.size === '1024x1024' && sent.model === 'gpt-image-1', `${sent.size}/${sent.model}`);

  const item = png.decode(fs.readFileSync(path.join(ws, 'src/main/resources/assets/textest/textures/item/ruby.png')));
  check('贴图被缩到 16×16', item.width === 16 && item.height === 16, `${item.width}×${item.height}`);
  let transparent = 0;
  let opaque = 0;
  for (let i = 3; i < item.data.length; i += 4) (item.data[i] === 0 ? transparent += 1 : opaque += 1);
  check('物品贴图抠掉了白底', transparent > 0 && opaque > 0, `${transparent} 透明 / ${opaque} 不透明`);

  /* ---------------------------------------------------------- 方块贴图不抠底 */
  out = await run({ path: 'RP/tex/ruby_block.png', prompt: '红宝石方块', kind: 'block', size: 16 });
  const block = png.decode(fs.readFileSync(path.join(ws, 'RP/tex/ruby_block.png')));
  let blockOpaque = 0;
  for (let i = 3; i < block.data.length; i += 4) if (block.data[i] > 0) blockOpaque += 1;
  check('方块贴图保持不透明（满铺）', blockOpaque === 16 * 16, `${blockOpaque}/256`);

  /* ---------------------------------------------------------- 尺寸夹到 8~256 */
  out = await run({ path: 'RP/tex/big.png', prompt: '大图', kind: 'block', size: 999 });
  const big = png.decode(fs.readFileSync(path.join(ws, 'RP/tex/big.png')));
  check('尺寸被夹到 256', big.width === 256, `${big.width}`);

  /* ---------------------------------------------------------- 接口挂了要退回本地 */
  mode = 'fail';
  events = [];
  out = await run({ path: 'RP/tex/fallback.png', prompt: '接口挂了的图', kind: 'item', size: 16 }, events);
  check('接口失败仍然出图', out.ok && fs.existsSync(path.join(ws, 'RP/tex/fallback.png')));
  check('失败时告诉用户退回本地算法',
    events.some((e) => e.type === 'notice' && /生图接口没成功/.test(e.text)),
    events.map((e) => e.type).join(','));
  check('退回的那张标注为本地生成', /procedural|本地|程序化/.test(String(out.content)), String(out.content).split('\n')[0]);
  mode = 'ok';

  /* ---------------------------------------------------------- 自定义 HTTP 接口 */
  config.patch({
    image: {
      enabled: true,
      kind: 'custom-http',
      url: `${base}/custom`,
      apiKey: 'gw-key',
      body: '{"prompt":"{{prompt}}","n":1,"width":{{width}}}',
      responsePath: 'result.images.0',
    },
  });
  out = await run({ path: 'RP/tex/custom.png', prompt: '自定义接口', kind: 'item', size: 16 });
  check('自定义接口按 responsePath 取到图', out.ok && fs.existsSync(path.join(ws, 'RP/tex/custom.png')),
    String(out.content).split('\n')[0]);
  const customReq = seen[seen.length - 1];
  const customBody = JSON.parse(customReq.body || '{}');
  check('自定义请求体里的 {{变量}} 被换成真值',
    typeof customBody.prompt === 'string' && customBody.prompt.includes('自定义接口')
    && customBody.n === 1 && customBody.width === 16,
    `${String(customBody.prompt).slice(0, 30)} / width=${customBody.width}`);

  /* ---------------------------------------------------------- 没 key 时不调接口 */
  config.patch({ image: { enabled: true, kind: 'openai', baseURL: `${base}/v1`, apiKey: '', model: 'gpt-image-1' } });
  const before = seen.length;
  out = await run({ path: 'RP/tex/nokey.png', prompt: '没配 key', kind: 'item', size: 16 });
  check('没填 key 就不去调接口', seen.length === before && out.ok);
  check('没用接口时标注本地来源', /procedural|本地|程序化/.test(String(out.content)), String(out.content).split('\n')[0]);

  /* ---------------------------------------------------------- 动画帧带 */
  config.patch({ image: { enabled: false, kind: 'procedural' } });
  out = await run({ path: 'RP/tex/anim.png', prompt: '会闪的方块', kind: 'block', size: 16, frames: 4 });
  const anim = png.decode(fs.readFileSync(path.join(ws, 'RP/tex/anim.png')));
  check('多帧生成竖排帧带', anim.width === 16 && anim.height === 64, `${anim.width}×${anim.height}`);
  const mcmeta = path.join(ws, 'RP/tex/anim.png.mcmeta');
  check('同时写了 .mcmeta', fs.existsSync(mcmeta));
  if (fs.existsSync(mcmeta)) {
    const meta = JSON.parse(fs.readFileSync(mcmeta, 'utf8'));
    check('.mcmeta 里帧数与实际一致',
      meta.animation?.frames?.length === 4 && meta.animation.frametime > 0,
      `${meta.animation?.frames?.length} 帧 / frametime ${meta.animation?.frametime}`);
  } else {
    check('.mcmeta 里帧数与实际一致', false, '没有 .mcmeta');
  }

  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log(`失败项：${failed.map((x) => `${x.name}${x.extra ? `（${x.extra}）` : ''}`).join('、')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('贴图生图测试崩了：', err);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exitCode = 2;
});