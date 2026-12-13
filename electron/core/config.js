'use strict';
/**
 * 配置中心。
 *
 * 这个 App 与网站最大的不同就在这一层：网站把模型写死在自己的服务端，桌面版把
 * 「用哪个模型、走哪个接口」全部交回用户。所有与模型相关的东西都在 llm.profiles 里，
 * 一个 profile 就是一套 (接口格式, baseURL, key, 模型名, 采样参数)。
 *
 * 约定：
 *  - 磁盘上存明文 key（本机文件，和大多数桌面工具一致），渲染层永远拿不到原文，
 *    只拿到 masked；渲染层要改 key 时才把新 key 传上来。
 *  - 渲染层可以标记某个 key 字段为「保持原值」：传空字符串等于不改。
 */
const fs = require('node:fs');
const path = require('node:path');
const { dirs } = require('./paths');
const log = require('./logger');

const MASK = '••••••••';

function defaults() {
  return {
    version: 1,
    ui: {
      theme: 'light',
      skin: 'studio',
      sidebarOpen: true,
      assetsOpen: true,
      planMode: false,
      onboardingDone: false,
    },
    llm: {
      activeProfileId: 'default',
      profiles: [
        {
          id: 'default',
          name: 'DeepSeek',
          kind: 'openai', // openai | anthropic | gemini | custom
          baseURL: 'https://api.deepseek.com/v1',
          apiKey: '',
          model: 'deepseek-chat',
          contextWindow: 128000,
          maxTokens: 8192,
          temperature: 0.3,
          reasoning: 'off', // off | low | medium | high
          headers: {},
          toolMode: 'native', // native | prompt（模型不支持工具调用时退化成提示词协议）
        },
      ],
      // 这一轮最多同时派几个帮手（对应网站上的「集群」开关）
      crew: 'auto',
      crewMax: 3,
    },
    image: {
      enabled: false,
      kind: 'openai-images', // openai-images | custom-http | procedural
      baseURL: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-image-1',
      size: '1024x1024',
      // custom-http: 自定义请求，模板里的 {{prompt}} {{size}} 会被替换
      url: '',
      headers: {},
      body: '',
      responsePath: 'data.0.b64_json',
      style: '',
    },
    web: {
      enabled: false,
      provider: 'tavily', // tavily | serper | custom
      baseURL: 'https://api.tavily.com',
      apiKey: '',
    },
    toolchain: {
      javaPath: '',
      gradlePath: '',
      autoDownloadJdk: true,
      jdkRelease: 21,
      gradleVersion: '8.10.2',
    },
    build: {
      timeoutSeconds: 900,
      autoBuildAfterEdit: true,
      offline: false,
      keepGradleDaemon: false,
      // 编译依赖走国内镜像（阿里云 / BMCLAPI），官方仓库留作兜底
      mirrors: true,
    },
    kernel: {
      maxSteps: 160,
      subagentMax: 3,
      showThinking: true,
      streamSay: true,
      requestTimeoutSeconds: 300,
      retryLimit: 2,
    },
    paths: {
      lastProject: '',
    },
  };
}

let state = null;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function merge(base, patch) {
  if (!isPlainObject(patch)) return patch === undefined ? base : patch;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = merge(out[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

function normalize(cfg) {
  const d = defaults();
  const merged = merge(d, cfg || {});
  if (!Array.isArray(merged.llm.profiles) || !merged.llm.profiles.length) {
    merged.llm.profiles = d.llm.profiles;
  }
  // profile 去重 + 补齐字段
  const seen = new Set();
  merged.llm.profiles = merged.llm.profiles
    .filter((p) => p && typeof p === 'object')
    .map((p, i) => ({
      id: String(p.id || `p${i + 1}`),
      name: String(p.name || `配置 ${i + 1}`),
      kind: ['openai', 'anthropic', 'gemini', 'custom'].includes(p.kind) ? p.kind : 'openai',
      baseURL: String(p.baseURL || ''),
      apiKey: String(p.apiKey || ''),
      model: String(p.model || ''),
      contextWindow: Number(p.contextWindow) > 0 ? Number(p.contextWindow) : 128000,
      maxTokens: Number(p.maxTokens) > 0 ? Number(p.maxTokens) : 8192,
      temperature: typeof p.temperature === 'number' ? p.temperature : 0.3,
      reasoning: ['off', 'low', 'medium', 'high'].includes(p.reasoning) ? p.reasoning : 'off',
      headers: isPlainObject(p.headers) ? p.headers : {},
      toolMode: p.toolMode === 'prompt' ? 'prompt' : 'native',
    }))
    .filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  if (!merged.llm.profiles.some((p) => p.id === merged.llm.activeProfileId)) {
    merged.llm.activeProfileId = merged.llm.profiles[0].id;
  }
  return merged;
}

function load() {
  if (state) return state;
  const file = dirs.configFile();
  try {
    const raw = fs.readFileSync(file, 'utf8');
    state = normalize(JSON.parse(raw));
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn('配置读取失败，用默认值：', err.message);
    state = normalize({});
  }
  return state;
}

function save() {
  const file = dirs.configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
}

function get() {
  return load();
}

function patch(patchObj) {
  load();
  state = normalize(merge(state, patchObj));
  save();
  return state;
}

/** 渲染层看到的版本：key 只给掩码和「有没有配」。 */
function publicView() {
  const cfg = load();
  const view = JSON.parse(JSON.stringify(cfg));
  view.llm.profiles = view.llm.profiles.map((p) => ({
    ...p,
    apiKey: p.apiKey ? MASK + p.apiKey.slice(-4) : '',
    hasKey: !!p.apiKey,
  }));

  const imageHeaders = { ...cfg.image.headers };
  view.image = { ...cfg.image, headers: imageHeaders, apiKey: cfg.image.apiKey ? MASK + cfg.image.apiKey.slice(-4) : '', hasKey: !!cfg.image.apiKey };
  view.web = { ...cfg.web, apiKey: cfg.web.apiKey ? MASK + cfg.web.apiKey.slice(-4) : '', hasKey: !!cfg.web.apiKey };
  return view;
}

/** 从渲染层回来的配置：掩码等同于「没改」。 */
function fromRenderer(incoming) {
  const cfg = load();
  const clean = JSON.parse(JSON.stringify(incoming || {}));
  if (Array.isArray(clean.llm?.profiles)) {
    clean.llm.profiles = clean.llm.profiles.map((p) => {
      const prev = cfg.llm.profiles.find((x) => x.id === p.id);
      let apiKey = p.apiKey;
      if (typeof apiKey !== 'string' || apiKey.startsWith(MASK)) apiKey = prev ? prev.apiKey : '';
      return { ...p, apiKey };
    });
  }
  if (clean.image && (typeof clean.image.apiKey !== 'string' || clean.image.apiKey.startsWith(MASK))) {
    clean.image.apiKey = typeof clean.image.apiKey === 'string' && clean.image.apiKey.startsWith(MASK) ? cfg.image.apiKey : clean.image.apiKey || cfg.image.apiKey;
  }
  if (clean.web && (typeof clean.web.apiKey !== 'string' || clean.web.apiKey.startsWith(MASK))) {
    clean.web.apiKey = typeof clean.web.apiKey === 'string' && clean.web.apiKey.startsWith(MASK) ? cfg.web.apiKey : clean.web.apiKey || cfg.web.apiKey;
  }
  return clean;
}

function activeProfile() {
  const cfg = load();
  return cfg.llm.profiles.find((p) => p.id === cfg.llm.activeProfileId) || cfg.llm.profiles[0];
}

module.exports = { get, patch, save, publicView, fromRenderer, defaults, activeProfile, MASK };
