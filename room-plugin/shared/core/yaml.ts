// A deliberately small YAML subset for template front matter: nested maps and lists
// by indentation, `- ` list items (scalars or maps), inline `[a, b]` lists, quoted
// or plain scalars, numbers, booleans and null. Anything else is a parse error with
// a line number, so a broken template is refused rather than half-read.

export type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

interface Line { indent: number; text: string; no: number }

export class YamlError extends Error {
  readonly line: number;
  constructor(message: string, line: number) { super(`第 ${line} 行：${message}`); this.line = line; }
}

export function splitFrontMatter(source: string): { head: string; body: string; headStartLine: number } | null {
  const text = source.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---', 4);
  if (end < 0) return null;
  const after = text.indexOf('\n', end + 4);
  return { head: text.slice(4, end + 1), body: after < 0 ? '' : text.slice(after + 1), headStartLine: 2 };
}

function scalar(raw: string, no: number): YamlValue {
  const value = raw.trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) throw new YamlError('行内列表缺少 ]', no);
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(',').map(part => scalar(part, no)) : [];
  }
  if (value.startsWith('{')) throw new YamlError('不支持行内映射，请换行书写', no);
  return value;
}

function stripComment(text: string): string {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || text[i - 1] === ' ')) return text.slice(0, i);
  }
  return text;
}

export function parseYaml(source: string, firstLine = 1): YamlValue {
  const lines: Line[] = [];
  source.replace(/\r\n/g, '\n').split('\n').forEach((raw, index) => {
    if (/\t/.test(raw.match(/^\s*/)?.[0] ?? '')) throw new YamlError('缩进不能用制表符', index + firstLine);
    const text = stripComment(raw).replace(/\s+$/, '');
    if (!text.trim()) return;
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim(), no: index + firstLine });
  });
  let pos = 0;

  function block(indent: number): YamlValue {
    const first = lines[pos];
    if (!first || first.indent < indent) return null;
    if (first.text.startsWith('- ') || first.text === '-') return list(first.indent);
    return map(first.indent);
  }

  function list(indent: number): YamlValue[] {
    const out: YamlValue[] = [];
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const line = lines[pos];
      const rest = line.text === '-' ? '' : line.text.slice(2);
      if (!rest) { pos++; out.push(block(indent + 1)); continue; }
      const keyMatch = rest.match(/^([A-Za-z_][\w-]*):(\s|$)/);
      if (keyMatch) {
        // "- key: value" starts a map whose further keys sit two columns deeper.
        const itemIndent = indent + 2;
        lines[pos] = { indent: itemIndent, text: rest, no: line.no };
        out.push(map(itemIndent));
      } else {
        pos++;
        out.push(scalar(rest, line.no));
      }
    }
    return out;
  }

  function map(indent: number): { [key: string]: YamlValue } {
    const out: { [key: string]: YamlValue } = {};
    while (pos < lines.length && lines[pos].indent === indent) {
      const line = lines[pos];
      if (line.text.startsWith('- ')) throw new YamlError('这里应该是「键: 值」，却出现了列表项', line.no);
      const match = line.text.match(/^([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
      if (!match) throw new YamlError(`无法解析：${line.text}`, line.no);
      const [, key, rest] = match;
      if (key in out) throw new YamlError(`键「${key}」重复`, line.no);
      pos++;
      if (rest !== undefined && rest !== '') {
        if (rest === '|') {
          const parts: string[] = [];
          while (pos < lines.length && lines[pos].indent > indent) { parts.push(lines[pos].text); pos++; }
          out[key] = parts.join('\n');
        } else out[key] = scalar(rest, line.no);
      } else if (pos < lines.length && lines[pos].indent > indent) {
        out[key] = block(lines[pos].indent);
      } else if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith('- ')) {
        out[key] = list(indent);
      } else out[key] = null;
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('缩进不一致', lines[pos].no);
    return out;
  }

  const value = block(0);
  if (pos < lines.length) throw new YamlError('多余的内容或缩进不一致', lines[pos].no);
  return value;
}
