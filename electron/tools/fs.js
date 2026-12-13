'use strict';
/**
 * 文件工具：read / write / edit / ls / glob / grep / delete。
 *
 * 所有路径都锁在工程 workspace 里（resolveInside）。给模型的报错要说人话 ——
 * 它看不懂 stack trace，但对「文件不存在，当前目录有 a.java b.java」这种能立刻改对。
 */
const fs = require('node:fs');
const path = require('node:path');
const { resolveInside } = require('../core/paths');

const MAX_READ = 200 * 1024;

/**
 * 必填参数检查。
 *
 * 模型偶尔会把参数写坏（少个字段、或者 JSON 漏了引号进了 _raw），
 * 那就不是「文件不存在」，得直说缺什么——否则它看到 EISDIR 这种词只会更懵。
 */
function need(args, fields) {
  const missing = fields.filter((f) => args[f] === undefined || args[f] === null || args[f] === '');
  if (!missing.length) return null;
  const raw = args._raw ? `\n（你给的 arguments 没能解析成 JSON：${String(args._raw).slice(0, 120)}）` : '';
  return { ok: false, content: `缺参数：${missing.join('、')}。这个工具需要 ${fields.join('、')}。${raw}` };
}

function rel(ctx, abs) {
  return path.relative(ctx.workspace, abs).replace(/\\/g, '/');
}

function tree(dir, base, depth) {
  if (depth < 0) return [];
  let items;
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const item of items) {
    if (['.git', 'build', '.gradle', 'node_modules', 'run'].includes(item.name)) continue;
    const abs = path.join(dir, item.name);
    const relPath = path.relative(base, abs).replace(/\\/g, '/');
    if (item.isDirectory()) {
      out.push({ path: `${relPath}/`, dir: true });
      if (out.length < 400) out.push(...tree(abs, base, depth - 1));
    } else {
      let size = 0;
      try { size = fs.statSync(abs).size; } catch { /* ignore */ }
      out.push({ path: relPath, size });
    }
  }
  return out;
}

const read = {
  name: 'read',
  description: '读一个文本文件（可以只读片段）。路径相对工程根目录。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，例如 src/main/java/com/example/mymod/MyMod.java' },
      offset: { type: 'integer', description: '从第几行开始（1 起）' },
      limit: { type: 'integer', description: '最多读多少行' },
    },
    required: ['path'],
  },
  async run(args, ctx) {
    const missing = need(args, ['path']);
    if (missing) return missing;
    const abs = resolveInside(ctx.workspace, args.path);
    if (!fs.existsSync(abs)) {
      const dir = path.dirname(abs);
      const near = fs.existsSync(dir) ? fs.readdirSync(dir).slice(0, 30).join(', ') : '（目录也不存在）';
      return { ok: false, content: `文件不存在：${args.path}\n同目录下有：${near}` };
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      const items = tree(abs, ctx.workspace, 2).slice(0, 200).map((x) => x.path);
      return { ok: true, content: `这是目录，里面是：\n${items.join('\n')}` };
    }
    if (stat.size > MAX_READ) {
      return { ok: false, content: `文件太大（${(stat.size / 1024).toFixed(0)} KB），请用 offset/limit 分段读。` };
    }
    const text = fs.readFileSync(abs, 'utf8');
    const lines = text.split('\n');
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.min(Number(args.limit) || 2000, 4000);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = slice.map((l, i) => `${String(offset + i).padStart(4, ' ')}| ${l}`).join('\n');
    const tail = offset - 1 + limit < lines.length ? `\n…（还有 ${lines.length - (offset - 1 + limit)} 行）` : '';
    return { ok: true, content: numbered + tail, meta: { lines: lines.length } };
  },
};

const write = {
  name: 'write',
  description: '写一个文件（整份覆盖，不存在就新建）。写 Java、JSON、贴图元数据都用它。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '相对工程根目录的路径' },
      content: { type: 'string', description: '完整文件内容' },
    },
    required: ['path', 'content'],
  },
  async run(args, ctx) {
    const absent = need(args, ['path', 'content']);
    if (absent) return absent;
    const abs = resolveInside(ctx.workspace, args.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const content = String(args.content ?? '');
    const existed = fs.existsSync(abs);
    fs.writeFileSync(abs, content, 'utf8');
    const lines = content.split('\n').length;
    return {
      ok: true,
      content: `${existed ? '已覆盖' : '已创建'} ${args.path}（${lines} 行，${content.length} 字节）`,
      meta: { path: rel(ctx, abs), created: !existed, lines },
    };
  },
};

const edit = {
  name: 'edit',
  description: '改文件里的一小段：把 old_string 换成 new_string。old_string 必须在文件里唯一出现。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: '要被替换的原文（包含足够上下文，保证唯一）' },
      new_string: { type: 'string', description: '替换成什么' },
      replace_all: { type: 'boolean', description: '是否替换全部出现处' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async run(args, ctx) {
    const missing = need(args, ['path', 'old_string']);
    if (missing) return missing;
    const abs = resolveInside(ctx.workspace, args.path);
    if (!fs.existsSync(abs)) return { ok: false, content: `文件不存在：${args.path}` };
    const text = fs.readFileSync(abs, 'utf8');
    const oldStr = String(args.old_string ?? '');
    const newStr = String(args.new_string ?? '');
    if (!oldStr) return { ok: false, content: 'old_string 不能为空' };
    const count = text.split(oldStr).length - 1;
    if (count === 0) {
      const hint = text.includes(oldStr.trim()) ? '（去掉了首尾空白之后能匹配上，注意缩进）' : '';
      return { ok: false, content: `在 ${args.path} 里找不到这段原文${hint}。先用 read 看一眼再改。` };
    }
    if (count > 1 && !args.replace_all) {
      return { ok: false, content: `这段原文在文件里出现了 ${count} 次，请带上更多上下文，或者传 replace_all: true。` };
    }
    const next = args.replace_all ? text.split(oldStr).join(newStr) : text.replace(oldStr, newStr);
    fs.writeFileSync(abs, next, 'utf8');
    return { ok: true, content: `已修改 ${args.path}（替换 ${args.replace_all ? count : 1} 处）`, meta: { path: args.path } };
  },
};

const ls = {
  name: 'ls',
  description: '列目录树，看清工程结构。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目录，默认工程根' },
      depth: { type: 'integer', description: '展开几层，默认 3' },
    },
  },
  async run(args, ctx) {
    const abs = resolveInside(ctx.workspace, args.path || '.');
    if (!fs.existsSync(abs)) return { ok: false, content: `目录不存在：${args.path}` };
    const items = tree(abs, ctx.workspace, Math.min(Number(args.depth) || 3, 6));
    const text = items.map((x) => (x.dir ? `${x.path}` : `${x.path}  (${x.size} B)`)).join('\n');
    return { ok: true, content: text || '（空目录）' };
  },
};

function globToRegExp(pattern) {
  let p = String(pattern).replace(/\\/g, '/');
  // **/*.java 这种写法也要能匹配根目录下的 A.java，所以前缀 **/ 允许为空
  let optionalPrefix = false;
  if (p.startsWith('**/')) {
    optionalPrefix = true;
    p = p.slice(3);
  }
  let re = '';
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') { re += '.*'; i += 1; } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if ('.+^${}()|[]\\'.includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(optionalPrefix ? `^(?:.*/)?${re}$` : `^${re}$`);
}

const glob = {
  name: 'glob',
  description: '按通配符找文件，例如 **/*.java 或 src/main/resources/**。',
  parameters: {
    type: 'object',
    properties: { pattern: { type: 'string' }, limit: { type: 'integer' } },
    required: ['pattern'],
  },
  async run(args, ctx) {
    const missing = need(args, ['pattern']);
    if (missing) return missing;
    const re = globToRegExp(args.pattern);
    const all = tree(ctx.workspace, ctx.workspace, 12).filter((x) => !x.dir);
    const hits = all.filter((x) => re.test(x.path)).slice(0, Math.min(Number(args.limit) || 120, 400));
    return { ok: true, content: hits.length ? hits.map((x) => x.path).join('\n') : '没有匹配的文件' };
  },
};

const grep = {
  name: 'grep',
  description: '在工程里搜正则，返回带行号的命中。找注册代码、找某个 ID 用得上。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '正则表达式' },
      include: { type: 'string', description: '只搜这些文件，如 *.java' },
      limit: { type: 'integer' },
    },
    required: ['pattern'],
  },
  async run(args, ctx) {
    const missing = need(args, ['pattern']);
    if (missing) return missing;
    let re;
    try {
      re = new RegExp(args.pattern, 'm');
    } catch (err) {
      return { ok: false, content: `正则不合法：${err.message}` };
    }
    const includeRe = args.include ? globToRegExp(args.include) : null;
    const files = tree(ctx.workspace, ctx.workspace, 12)
      .filter((x) => !x.dir && x.size < 512 * 1024)
      .filter((x) => (includeRe ? includeRe.test(path.basename(x.path)) : true))
      .slice(0, 3000);
    const hits = [];
    for (const file of files) {
      let text;
      try { text = fs.readFileSync(path.join(ctx.workspace, file.path), 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (re.test(lines[i])) {
          hits.push(`${file.path}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
          if (hits.length >= Math.min(Number(args.limit) || 80, 300)) break;
        }
      }
      if (hits.length >= Math.min(Number(args.limit) || 80, 300)) break;
    }
    return { ok: true, content: hits.length ? hits.join('\n') : '没有命中' };
  },
};

const remove = {
  name: 'delete',
  description: '删掉一个文件（不能删目录，避免误伤）。',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
  async run(args, ctx) {
    const missing = need(args, ['path']);
    if (missing) return missing;
    const abs = resolveInside(ctx.workspace, args.path);
    if (!fs.existsSync(abs)) return { ok: false, content: `文件不存在：${args.path}` };
    if (fs.statSync(abs).isDirectory()) return { ok: false, content: '这里只删文件，目录请让用户手动处理。' };
    fs.unlinkSync(abs);
    return { ok: true, content: `已删除 ${args.path}` };
  },
};

module.exports = { tools: [read, write, edit, ls, glob, grep, remove], globToRegExp, tree };