import { parseDocument, stringify } from './vendor/markdown.mjs';

function splitSource(source) {
  const opening = /^\uFEFF?---[ \t]*(\r?\n)/.exec(source);
  if (!opening) return { body: source, header: '', newline: '\n' };
  const rest = source.slice(opening[0].length);
  const end = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!end) throw new Error('文章信息缺少结尾的一行 ---。');
  return { body: rest.slice(end.index + end[0].length), header: rest.slice(0, end.index),
    prefix: opening[0], closing: end[0], newline: opening[1] };
}

function metadata(header) {
  const document = parseDocument(header || '{}', { uniqueKeys: true, stringKeys: true });
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue) throw new Error('文章信息有误：' + issue.message);
  const fields = document.toJS({ maxAliasCount: 20 });
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('文章信息需要使用 YAML 字段。');
  return { document, fields };
}

export function readArticle(source) {
  const { header, body } = splitSource(source);
  return { fields: metadata(header).fields, body };
}

export function createArticle(fields = {}, body = '') {
  const date = new Date();
  const localDate = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  const attributes = { title: '', slug: '', date: localDate, category: 'Minecraft', ...fields };
  return '---\n' + stringify(attributes, { lineWidth: 0 }) + '---\n' + body;
}

export function updateArticle(source, changes, body) {
  const section = splitSource(source);
  const { document, fields } = metadata(section.header);
  let changed = false;
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (value === undefined) {
      if (document.delete(key)) changed = true;
    } else if (JSON.stringify(fields[key]) !== JSON.stringify(value)) {
      document.set(key, value);
      changed = true;
    }
  }
  if (!section.prefix) {
    if (!changed) return body ?? section.body;
    return '---\n' + document.toString({ lineWidth: 0 }) + '---\n' + (body ?? section.body);
  }
  const header = changed ? document.toString({ lineWidth: 0 }).replace(/\r?\n/g, section.newline) : section.header;
  const content = body ?? section.body;
  const closing = section.closing + (content && !section.closing.endsWith('\n') ? section.newline : '');
  return section.prefix + header + closing + content;
}
