#!/usr/bin/env node
// Regenerates room.md from room.jsonl (R21). The plugin writes room.md with the same
// function, so the output is byte for byte what the plugin would have written.
//   node tools/render-record.mjs <room.jsonl> [--out <room.md>]    (default: room.md next to the jsonl)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { decodeLines } from '../shared/core/record.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';

const [file, ...rest] = process.argv.slice(2);
if (!file) { console.error('用法：render-record.mjs <room.jsonl> [--out <room.md>]'); process.exit(2); }
const outIndex = rest.indexOf('--out');
const out = outIndex >= 0 ? rest[outIndex + 1] : path.join(path.dirname(file), 'room.md');
const { events, errors } = decodeLines(fs.readFileSync(file, 'utf8'));
if (errors.length) { console.error(`记录有无法解析的行：${errors.join('；')}`); process.exit(1); }
const markdown = renderRoomMarkdown(events);
fs.writeFileSync(out, markdown);
console.log(`已生成 ${out}（${Buffer.byteLength(markdown)} 字节，sha256 ${crypto.createHash('sha256').update(markdown).digest('hex')}）`);
