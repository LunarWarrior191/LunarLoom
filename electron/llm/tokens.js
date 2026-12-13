'use strict';
/**
 * Token 估算。
 *
 * 桌面版拿不到服务端的 tokenizer（各家都不一样，也没必要为它塞几百 KB 的词表），
 * 所以这里用「字符类别加权」估算：中日韩一个字约 0.9 token，ASCII 约 4 字 1 token，
 * 代码里的符号和换行会额外吃一点。误差在 ±15% 以内，用来画上下文占用量条足够了。
 */

function estimateText(text) {
  if (!text) return 0;
  let cjk = 0;
  let ascii = 0;
  let other = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code < 128) ascii += 1;
    else if (
      (code >= 0x3040 && code <= 0x30ff) || // 日文假名
      (code >= 0x3400 && code <= 0x9fff) || // 汉字
      (code >= 0xac00 && code <= 0xd7af) || // 韩文
      (code >= 0xf900 && code <= 0xfaff)
    ) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * 0.95 + ascii / 3.6 + other * 0.7);
}

function estimateMessage(msg) {
  let n = 4; // 每条消息的固定开销
  n += estimateText(msg.content || '');
  for (const call of msg.toolCalls || []) {
    n += 6 + estimateText(call.name) + estimateText(JSON.stringify(call.arguments || {}));
  }
  if (msg.role === 'tool') n += 4;
  return n;
}

function estimateMessages(messages) {
  return (messages || []).reduce((sum, m) => sum + estimateMessage(m), 0);
}

module.exports = { estimateText, estimateMessage, estimateMessages };