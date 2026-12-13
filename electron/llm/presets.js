'use strict';
/**
 * 设置页里的「一键选厂」预设。
 *
 * 用户不用记 baseURL 和模型名，点一家、填 key 就能用。所有预设都是可改的模板，
 * 改完就变成用户自己的 profile —— 桌面版不锁定任何一家。
 */

const PRESETS = [
  {
    id: 'deepseek', label: 'DeepSeek', kind: 'openai',
    baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    contextWindow: 128000, maxTokens: 8192, reasoning: 'off',
    note: 'deepseek-chat 快、稳，适合日常写代码；deepseek-reasoner 会先想再写。',
  },
  {
    id: 'openai', label: 'OpenAI', kind: 'openai',
    baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1',
    contextWindow: 1048576, maxTokens: 16384, reasoning: 'off',
    note: '工具调用最稳。余额和网络需要自己解决。',
  },
  {
    id: 'anthropic', label: 'Anthropic Claude', kind: 'anthropic',
    baseURL: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514',
    contextWindow: 200000, maxTokens: 8192, reasoning: 'off',
    note: '写长文件很稳，工具调用格式和 OpenAI 不同，本程序已适配。',
  },
  {
    id: 'gemini', label: 'Google Gemini', kind: 'gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash',
    contextWindow: 1048576, maxTokens: 8192, reasoning: 'off',
    note: '有免费额度，适合先试。',
  },
  {
    id: 'moonshot', label: 'Moonshot Kimi', kind: 'openai',
    baseURL: 'https://api.moonshot.cn/v1', model: 'kimi-k2-0905-preview',
    contextWindow: 262144, maxTokens: 8192, reasoning: 'off',
  },
  {
    id: 'qwen', label: '通义千问 DashScope', kind: 'openai',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-coder-plus',
    contextWindow: 262144, maxTokens: 8192, reasoning: 'off',
  },
  {
    id: 'zhipu', label: '智谱 GLM', kind: 'openai',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6',
    contextWindow: 200000, maxTokens: 8192, reasoning: 'off',
  },
  {
    id: 'openrouter', label: 'OpenRouter', kind: 'openai',
    baseURL: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4',
    contextWindow: 200000, maxTokens: 8192, reasoning: 'off',
    note: '一个 key 走几十家模型，模型名写 provider/model。',
  },
  {
    id: 'ollama', label: 'Ollama（本地）', kind: 'openai',
    baseURL: 'http://localhost:11434/v1', model: 'qwen2.5-coder:14b',
    contextWindow: 32768, maxTokens: 4096, reasoning: 'off',
    note: '不需要 key。本地模型的工具调用能力参差不齐，写文件失败时可在高级里切成「提示词协议」。',
  },
  {
    id: 'lmstudio', label: 'LM Studio（本地）', kind: 'openai',
    baseURL: 'http://localhost:1234/v1', model: 'qwen2.5-coder-14b-instruct',
    contextWindow: 32768, maxTokens: 4096, reasoning: 'off',
  },
  {
    id: 'oneapi', label: '中转站 / one-api', kind: 'openai',
    baseURL: 'https://你的中转域名/v1', model: 'gpt-4.1',
    contextWindow: 128000, maxTokens: 8192, reasoning: 'off',
    note: '把域名换掉即可，接口按 OpenAI 格式。',
  },
  {
    id: 'custom', label: '自定义接口', kind: 'custom',
    baseURL: '', model: '',
    contextWindow: 128000, maxTokens: 8192, reasoning: 'off',
    note: '完全自己填：地址、路径、header、模型名。',
  },
];

const IMAGE_PRESETS = [
  {
    id: 'openai-images', label: 'OpenAI Images', kind: 'openai-images',
    baseURL: 'https://api.openai.com/v1', model: 'gpt-image-1', size: '1024x1024',
    note: 'gpt-image-1 / dall-e-3。生成 1024 见方后本程序会缩到 16×16 像素风。',
  },
  {
    id: 'procedural', label: '本地程序化贴图（不用 API）', kind: 'procedural',
    baseURL: '', model: '', size: '16x16',
    note: '不联网，按提示词和调色板生成 16×16 像素贴图。没有生图 API 时的兜底。',
  },
  {
    id: 'custom-http', label: '自定义 HTTP 生图', kind: 'custom-http',
    baseURL: '', model: '', size: '1024x1024',
    note: '自己写 url / body / 返回路径，{{prompt}}、{{size}}、{{model}} 会被替换。',
  },
];

module.exports = { PRESETS, IMAGE_PRESETS };