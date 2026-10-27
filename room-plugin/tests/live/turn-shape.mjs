// Shape of relay turns in a room.jsonl, without their text: per relay dispatch, the reply length, tool count,
// whether each document block marker is there, and the stop that followed.
//
//   node tests/live/turn-shape.mjs <room.jsonl> [relay id]
import fs from 'node:fs';

const [file, only] = process.argv.slice(2);
const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const queued = events.filter(e => e.event === 'dispatch_queued' && e.relay_id && (!only || e.relay_id === only));
for (const q of queued) {
  const done = events.find(e => ['turn_completed', 'turn_failed', 'turn_canceled'].includes(e.event) && e.messageId === q.messageId);
  const text = done?.text ?? '';
  const marks = ['指令单', '交付说明', '验收报告'].map(b => `${b}:${text.includes(`<<<${b}>>>`) ? '开' : '-'}${text.includes(`<<<${b}结束>>>`) ? '闭' : '-'}`).join(' ');
  const stop = events.find(e => e.event === 'stop' && e.seq > (done?.seq ?? q.seq) && e.relay_id === q.relay_id);
  console.log(`${q.relay_id} ${q.relay_step}/${q.kind} ${q.messageId} → ${done ? `${done.event} 回复 ${text.length} 字 · 工具 ${done.tools?.count ?? '-'} · ${marks} · 运行 ${Math.round((done.run_ms ?? 0) / 1000)} 秒` : '没有结果'}${stop ? ` · 之后停点 ${stop.reason}` : ''}`);
}
