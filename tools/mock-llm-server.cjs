#!/usr/bin/env node
/**
 * 本地假模型服务。
 *
 * 三个用途：
 *   1. 没有 API key 时先把程序跑通 —— 它按「剧本」流式吐字、调工具，行为跟真模型
 *      一样（同样是 SSE + 增量工具调用）；
 *   2. 端到端测试用（scripts/e2e.js 直接起它）；
 *   3. 验证三种接口格式的适配器：同一份剧本分别用 OpenAI / Anthropic / Gemini
 *      三种线上格式吐出来，看 client.js 解析出来的是不是同一件事。
 *
 * 单独跑：node tools/mock-llm-server.cjs  →  http://127.0.0.1:8787
 * 在「设置 → 模型」里把接口地址填成对应格式的那个路径，key 随便写。
 */
const http = require('node:http');

const PORT = Number(process.env.MOCK_PORT || 8787);

/**
 * 按对话进行到第几步，返回这一轮的剧本。
 * @param {string} system 系统提示词正文（从各家请求里抠出来的）
 * @param {number} step   已经发生过几轮 assistant 回复
 */
function scriptFor(system, step) {
  const target = system || '';
  const bedrock = /基岩版/.test(target) && /bedrock/.test(target);
  const ns = (target.match(/modid：(\w+)/) || [])[1] || 'mymod';
  const dirs = bedrock
    ? {
      block: 'BP/blocks', item: 'BP/items', texture: 'RP/textures/blocks', lang: 'BP/texts',
    }
    : {
      block: 'src/main/resources/assets/' + ns + '/textures/block',
      item: 'src/main/resources/assets/' + ns + '/textures/item',
      lang: 'src/main/resources/assets/' + ns + '/lang',
    };

  const steps = [
    {
      text: '好，我先拆一下这件活：一个自定义方块 + 一张贴图 + 语言文本，最后编译验证。',
      tools: [
        {
          name: 'todo_write',
          arguments: {
            items: [
              { text: '写方块定义', done: false },
              { text: '画贴图', done: false },
              { text: '补语言文件', done: false },
              { text: '检查并编译', done: false },
            ],
          },
        },
        {
          name: 'write',
          arguments: {
            path: `${dirs.block}/ruby_block.json`,
            content: JSON.stringify({
              format_version: '1.21.0',
              'minecraft:block': {
                description: { identifier: `${ns}:ruby_block` },
                components: { 'minecraft:material_instances': { '*': { texture: 'ruby_block' } } },
              },
            }, null, 2),
          },
        },
      ],
    },
    {
      text: '方块定义写好了，接着画贴图。',
      tools: [
        { name: 'mc_texture', arguments: { path: `${dirs.texture}/ruby_block.png`, prompt: '红色宝石方块，边缘有暗色纹理', kind: 'block', size: 16 } },
        {
          name: 'write',
          arguments: {
            path: `${dirs.lang}/zh_CN.lang`,
            content: `tile.${ns}:ruby_block.name=红宝石块\n`,
          },
        },
      ],
    },
    {
      text: '贴图和语言都到位了，跑一遍检查。',
      tools: [{ name: 'mc_check', arguments: {} }],
    },
    {
      text: '检查没问题，编译。',
      tools: [{ name: 'mc_build', arguments: {} }],
    },
    {
      text: '做好了。装法：双击 .mcaddon 导入，或者把 jar 丢进 mods。红宝石块可以用 4 个红石 + 1 个钻石合成（想加配方跟我说）。',
      tools: [],
    },
  ];
  return steps[Math.min(step, steps.length - 1)];
}

function cors() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
  };
}

function eventStream(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    ...cors(),
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sse(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

/* ------------------------------------------------------------ OpenAI 格式 */

async function serveOpenAI(req, res) {
  const body = await readBody(req);
  const messages = body.messages || [];
  const system = messages.find((m) => m.role === 'system')?.content || '';
  const step = scriptFor(system, messages.filter((m) => m.role === 'assistant').length);

  // 不带 stream 的请求，或路径里带 /whole/ 的（测试用）：直接回整包，
  // 顺便覆盖客户端「网关不支持流」的退路。
  if (!body.stream || /\/whole\//.test(req.url || '')) {
    res.writeHead(200, { 'content-type': 'application/json', ...cors() });
    res.end(JSON.stringify({
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: step.text,
          tool_calls: (step.tools || []).map((t, i) => ({
            id: `call_whole_${i}`,
            type: 'function',
            function: { name: t.name, arguments: JSON.stringify(t.arguments || {}) },
          })),
        },
        finish_reason: (step.tools || []).length ? 'tool_calls' : 'stop',
      }],
      usage: { prompt_tokens: 1800, completion_tokens: 260 },
    }));
    return;
  }

  eventStream(res);
  const text = step.text || '';
  for (let i = 0; i < text.length; i += 8) {
    sse(res, { choices: [{ index: 0, delta: { content: text.slice(i, i + 8) } }] });
    await sleep(12);
  }
  for (const [index, call] of (step.tools || []).entries()) {
    const id = `call_${Date.now()}_${index}`;
    sse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name: call.name, arguments: '' } }] } }] });
    const args = JSON.stringify(call.arguments || {});
    for (let i = 0; i < args.length; i += 60) {
      sse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(i, i + 60) } }] } }] });
    }
  }
  sse(res, {
    choices: [{ index: 0, delta: {}, finish_reason: (step.tools || []).length ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 1800, completion_tokens: 260 },
  });
  res.write('data: [DONE]\n\n');
  res.end();
}

/* ------------------------------------------------------------ Anthropic 格式 */

async function serveAnthropic(req, res) {
  const body = await readBody(req);
  const messages = body.messages || [];
  const system = typeof body.system === 'string' ? body.system
    : Array.isArray(body.system) ? body.system.map((s) => s.text || '').join('\n') : '';
  const step = scriptFor(system, messages.filter((m) => m.role === 'assistant').length);

  eventStream(res);
  sse(res, {
    type: 'message_start',
    message: { id: 'msg_mock', role: 'assistant', content: [], usage: { input_tokens: 1800, output_tokens: 0 } },
  });

  sse(res, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  const text = step.text || '';
  for (let i = 0; i < text.length; i += 8) {
    sse(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 8) } });
    await sleep(10);
  }
  sse(res, { type: 'content_block_stop', index: 0 });

  let index = 1;
  for (const call of step.tools || []) {
    sse(res, {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: `toolu_${index}`, name: call.name, input: {} },
    });
    const args = JSON.stringify(call.arguments || {});
    // Anthropic 的增量是 partial_json 片段
    for (let i = 0; i < args.length; i += 50) {
      sse(res, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: args.slice(i, i + 50) } });
    }
    sse(res, { type: 'content_block_stop', index });
    index += 1;
  }

  sse(res, {
    type: 'message_delta',
    delta: { stop_reason: (step.tools || []).length ? 'tool_use' : 'end_turn' },
    usage: { output_tokens: 260 },
  });
  sse(res, { type: 'message_stop' });
  res.end();
}

/* ------------------------------------------------------------ Gemini 格式 */

async function serveGemini(req, res) {
  const body = await readBody(req);
  const contents = body.contents || [];
  const system = (body.systemInstruction?.parts || []).map((p) => p.text || '').join('\n');
  const step = scriptFor(system, contents.filter((c) => c.role === 'model').length);

  eventStream(res);
  const text = step.text || '';
  for (let i = 0; i < text.length; i += 8) {
    sse(res, { candidates: [{ content: { role: 'model', parts: [{ text: text.slice(i, i + 8) }] } }] });
    await sleep(10);
  }
  const parts = (step.tools || []).map((t) => ({ functionCall: { name: t.name, args: t.arguments || {} } }));
  if (parts.length) {
    sse(res, { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] });
  }
  sse(res, {
    candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 260 },
  });
  res.end();
}

/* ------------------------------------------------------------ 路由 */

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors());
    res.end();
    return;
  }
  const url = req.url || '';
  try {
    if (url.includes('/chat/completions')) return await serveOpenAI(req, res);
    // Anthropic 的 baseURL 尾部可能是 /v1，路径是 /v1/messages
    if (/\/messages(\?|$)/.test(url)) return await serveAnthropic(req, res);
    if (/streamGenerateContent/.test(url) || /\/models\/[^/]+:generateContent/.test(url)) return await serveGemini(req, res);
    res.writeHead(404, { 'content-type': 'application/json', ...cors() });
    res.end(JSON.stringify({ error: { message: `假模型服务没有这个路径：${url}` } }));
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json', ...cors() });
      res.end(JSON.stringify({ error: { message: err.message } }));
    } else {
      try { res.end(); } catch { /* 已经断了 */ }
    }
  }
});

function start(port = PORT) {
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ port, close: () => server.close() }));
  });
}

module.exports = { start, scriptFor };

if (require.main === module) {
  start().then(({ port }) => {
    console.log(`假模型服务已启动：http://127.0.0.1:${port}`);
    console.log('  OpenAI 兼容：  http://127.0.0.1:%d/v1', port);
    console.log('  Anthropic：    http://127.0.0.1:%d/v1', port);
    console.log('  Gemini：       http://127.0.0.1:%d/v1beta', port);
    console.log('key 随便写，模型名随便填。');
  });
}
