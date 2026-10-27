// Replaces every body, note and message of a room.jsonl copy by its length, in place (evidence keeps
// structure and counts only, as in checkpoint one). The copy must still validate.
//
//   node tests/live/scrub-record.mjs <room.jsonl> [more…]
import fs from 'node:fs';

const placeholder = text => `<正文 ${text.length} 字，已省略>`;
for (const file of process.argv.slice(2)) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    const e = JSON.parse(line);
    for (const key of ['text', 'note', 'message', 'detail', 'doubt', 'error']) {
      if (typeof e[key] === 'string' && e[key] && !e[key].startsWith('<正文 ')) e[key] = placeholder(e[key]);
    }
    if (e.parse?.fields && typeof e.parse.fields === 'object') e.parse.fields = '<解析字段已省略>';
    return JSON.stringify(e);
  });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  console.log(`${file}：${lines.length} 行`);
}
