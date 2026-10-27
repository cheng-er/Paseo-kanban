// 0.8 checkpoint two seeds (T320–T329): rooms written straight into the plugin data
// home so the real-shell harness can drive the new UI without live sessions.
//   room-test-08        — a normal room (two answered questions); participants never created,
//                         so nothing live is touched (config sheet, drafts, two-window T325)
//   room-test-08-busy   — p1 holds an accepted-but-unanswered dispatch → 运行中 (T324)
//   room-test-08-fail   — 派活 1 验收未通过 with a mixed case list (T327)
//   room-test-08-done   — 派活 1 验收通过, executor session row in the session list
//   room-test-08-closed — finished room, all four sessions archived (R215/R216 visuals)
// Run after install-room-plugin.ps1:  node tests\ui\seed_08.ts
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { foldEvents, participant } from '../../shared/core/state.ts';
import { messageIdFor } from '../../shared/core/record.ts';
import { roomsDir, writeAtomic } from '../../server/store.ts';
import { dataHome } from '../../server/config.ts';

let roomN = 100;
const recordDir = (name: string) => path.join(process.env.ROOM_TEST_WORK ?? 'D:\\work\\_room-test',name,'输出');
function base(shortName: string, recordDir: string) {
  const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', label: 'Claude' }, { provider: 'codex', mode: 'auto', label: 'Codex' }], shortName, projectDir: recordDir.replace(/\\输出$/, '') });
  (f as { roomId: string }).roomId = `88888888-0000-4000-8000-${String(++roomN).padStart(12, '0')}`;
  (f.events[0] as { record_dir?: string; room_id?: string }).record_dir = recordDir;
  (f.events[0] as { room_id?: string }).room_id = f.roomId;
  (f.events[1] as { room_id?: string }).room_id = f.roomId;
  const q1host = f.push({ event: 'host_message', kind: 'task', to: ['p1', 'p2'], text: 'room-test 的开场题目：讨论一件小事', attachments: [] });
  f.push({ event: 'pin_changed', pin_id: 'pin-1', action: 'pin', source_seq: q1host.seq, replaces: null });
  f.push({ event: 'batch_opened', batch_id: `b${q1host.seq}`, host_message_seq: q1host.seq, to: ['p1', 'p2'], mode: 'auto', quote_seqs: [] });
  f.freeze(`b${q1host.seq}`);
  f.answer(`b${q1host.seq}`, { p1: '甲对开场题目的回答', p2: '乙对开场题目的回答' });
  const q2 = f.ask(['p1'], '第二个问题：再讨论一句');
  f.freeze(q2.batchId);
  f.answer(q2.batchId, { p1: '甲对第二个问题的回答，比较长一些的正文' });
  return f;
}

function turn(f: RoomFixture, pid: string, relayId: string, step: 'sheet' | 'execute' | 'verify', text: string, kind = step) {
  const s = f.state;
  const agentId = participant(s, pid)?.agentId ?? `agent-${pid}`;
  const mid = messageIdFor(f.roomId, f.lastSeq + 1);
  f.push({ event: 'dispatch_queued', participant_id: pid, agent_id: agentId, messageId: mid, kind, delivery: 'default', round: 1, counts_round: false, text: `${relayId} ${step} 包`, cc_seqs: [], provider: participant(s, pid)?.provider ?? 'claude', model: null, mode: participant(s, pid)?.mode ?? null, template_version: 1, prompt_version: 1, relay_id: relayId, relay_step: step });
  f.push({ event: 'dispatch_accepted', participant_id: pid, messageId: mid, delivery_state: 'accepted' });
  return f.push({ event: 'turn_completed', participant_id: pid, agent_id: agentId, messageId: mid, text, tools: { count: 1, files: ['版本.txt'] }, parse: { ok: true, fields: {} }, usage: { tokens: 10, source: 'reported' }, run_ms: 80000, wait_ms: 0 });
}

function seed(shortName: string, f: RoomFixture, recordDir: string) {
  const jsonl = path.join(recordDir, 'room.jsonl');
  fs.mkdirSync(recordDir, { recursive: true });
  fs.writeFileSync(jsonl, f.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const state = foldEvents(f.events);
  const snapshot = { last_seq: state.lastSeq, room_id: f.roomId, record_dir: recordDir, short_name: state.shortName, template: state.template, updated_at: state.lastTs, state };
  writeAtomic(path.join(roomsDir(), `${f.roomId}.json`), JSON.stringify(snapshot));
  console.log(`seeded ${shortName} seq=${state.lastSeq} at ${recordDir}`);
}

// A completed 派活 1 on top of the base room. `passed` picks the verdict text, the
// relay node and the relay_closed verdict. Executor session gets `agentId` only when
// the caller wants it listed — a live-list miss marks it removed on open rooms, so
// rooms that want a clean card pass null.
function task(f: RoomFixture, dir: string, passed: boolean, executorAgentId: string | null) {
  const impl = f.push({ event: 'host_message', kind: 'implement', to: ['x1'], text: '把版本.txt 里的数字改一个', attachments: [] });
  f.push({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, executor: { participant_id: 'x1', provider: 'codex', model: 'gpt-5.5', mode: 'auto', thinking: 'xhigh', label: 'Codex', write: 'direct' as const, resume: 'native' as const, env: {}, joined: true, reused_from: null }, verifier: 'p1', note: '', sheet_sections: [], flow: 'task', host_seq: impl.seq, quote_seqs: [] });
  f.push({ event: 'participant_created', participant_id: 'x1', agent_id: executorAgentId, provider: 'codex', model: null, mode: 'auto', title: 'Codex', role: 'executor', relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'execute_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'aaaa' }] }, relay_id: 'r1' });
  f.push({ event: 'lock_acquired', project_key: '08-task', relay_id: 'r1' });
  const d = turn(f, 'x1', 'r1', 'execute', '<<<交付说明>>>\n把版本.txt 里的 1 改成了 2\n<<<交付说明结束>>>');
  f.push({ event: 'artifact_written', kind: 'delivery', version: 1, artifacts: [{ path: `${dir}\\派活-1\\交付说明.md`, sha256: 'd1' }], sheet_version: null, missing_sections: [], source_seq: d.seq, relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'verify_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'bbbb' }] }, relay_id: 'r1' });
  const report = passed
    ? '结论：通过\n\n## 用例结果\n- 数字被改了一个 · 通过\n- 文件没有改坏 · 通过'
    : '结论：1 项不符\n\n## 用例结果\n- 数字要改成 2 · 不符：版本.txt 里还是 1\n- 文件没有改坏 · 通过';
  const v = turn(f, 'p1', 'r1', 'verify', `<<<验收报告>>>\n${report}\n<<<验收报告结束>>>`);
  f.push({ event: 'artifact_written', kind: 'verify_report', version: 1, artifacts: [{ path: `${dir}\\派活-1\\验收报告.md`, sha256: 'v1' }], sheet_version: null, missing_sections: [], source_seq: v.seq, relay_id: 'r1' });
  const verdict = passed ? { passed: true, failures: 0 } : { passed: false, failures: 1 };
  f.push({ event: 'relay_node', relay_id: 'r1', node: 'closed', text: passed ? '派活 1 完成：验收通过。' : '派活 1 验收未通过：1 项不符。', outcome: 'completed', verdict });
  f.push({ event: 'lock_released', project_key: '08-task', relay_id: 'r1' });
  f.push({ event: 'relay_closed', relay_id: 'r1', outcome: 'completed', verdict, reason: passed ? '验收通过' : '验收未通过' });
}

// ---- A: plain room (config sheet, composer drafts, two-window staleness)
{
  const dir = recordDir('08');
  seed('room-test-08', base('room-test-08', dir), dir);
}

// ---- B: p1 answering — an accepted dispatch without a turn end (T324)
{
  const dir = recordDir('08-busy');
  const f = base('room-test-08-busy', dir);
  // The fixture clock starts at a fixed past date; a stale accepted dispatch trips the
  // turn-timeout notice on the first tick. Move the clock to now so the room reads
  // as "answering right now".
  (f as unknown as { clock: number }).clock = Date.now();
  const q = f.ask(['p1'], '一个还在回答中的问题');
  f.freeze(q.batchId);
  f.accept('p1');
  seed('room-test-08-busy', f, dir);
}

// ---- C: failed verification (T327) — executor agent_id null keeps the card clean
{
  const dir = recordDir('08-fail');
  const f = base('room-test-08-fail', dir);
  task(f, dir, false, null);
  seed('room-test-08-fail', f, dir);
}

// ---- D: passed verification + a real executor session id (session-list row)
{
  const dir = recordDir('08-done');
  const f = base('room-test-08-done', dir);
  task(f, dir, true, 'agent-x1-done');
  seed('room-test-08-done', f, dir);
}

// ---- E: finished room, every session archived (drawer pills + closed composer)
{
  const dir = recordDir('08-closed');
  const f = base('room-test-08-closed', dir);
  // Sessions must exist on the record before the archive line can mark them; on a
  // closed room the observer never reconciles the fake ids away.
  f.push({ event: 'participant_created', participant_id: 'p1', agent_id: 'agent-08c-p1', provider: 'claude', model: null, mode: 'plan', title: 'Claude' });
  f.push({ event: 'participant_created', participant_id: 'p2', agent_id: 'agent-08c-p2', provider: 'codex', model: null, mode: 'auto', title: 'Codex' });
  f.push({ event: 'participant_created', participant_id: 'recorder', agent_id: 'agent-08c-rec', provider: 'grok', model: null, mode: null, title: 'Grok' });
  task(f, dir, true, 'agent-08c-x1');
  f.push({ event: 'finish_requested', note: '', final_summary: false, sessions: 'archive' });
  f.push({ event: 'sessions_archived', agent_ids: ['agent-08c-p1', 'agent-08c-p2', 'agent-08c-rec', 'agent-08c-x1'], reason: 'room_closed', failed: [] });
  f.push({ event: 'room_closed', outcome: 'finished', sessions: 'archived' });
  seed('room-test-08-closed', f, dir);
}

console.log(`data home: ${dataHome()}`);
