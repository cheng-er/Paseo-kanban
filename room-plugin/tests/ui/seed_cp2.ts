// 0.7 checkpoint two seeds (T146–T157): four quiet rooms written straight into the plugin data
// home so the real-shell harness can drive the new UI without live sessions.
//   room-test-cp2        — a normal room (two answered questions, opening pin) for composer tests
//   room-test-cp2-done   — adds a completed 派活 1 so the executor dropdown offers 沿用派活 1 的会话
//   room-test-cp2-legacy — a closed pre-0.7 relay for the read-only card (T154)
//   room-test-cp2-bad    — an interrupted 派活 for the bad/states card (board 5, T152 visuals)
// Run after install-room-plugin.ps1:  node tests\ui\seed_cp2.ts
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { foldEvents, participant } from '../../shared/core/state.ts';
import { messageIdFor } from '../../shared/core/record.ts';
import { roomsDir, writeAtomic } from '../../server/store.ts';
import { dataHome } from '../../server/config.ts';

const EXEC = (id: string) => ({ participant_id: id, provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct' as const, resume: 'native' as const, env: {}, joined: true, reused_from: null });

let roomN = 0;
function base(shortName: string, recordDir: string) {
  const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', label: 'Claude' }, { provider: 'codex', mode: 'auto', label: 'Codex' }], shortName, projectDir: recordDir.replace(/\\输出$/, '') });
  (f as { roomId: string }).roomId = `77777777-0000-4000-8000-${String(++roomN).padStart(12, '0')}`;
  (f.events[0] as { record_dir?: string; room_id?: string }).record_dir = recordDir;
  (f.events[0] as { room_id?: string }).room_id = f.roomId;
  (f.events[1] as { room_id?: string }).room_id = f.roomId;
  // The opening pin lands at first-message seq + 1, exactly like the engine's startRoom
  // (shared/core/context.ts openingPin): host_message, pin_changed, then batch_opened.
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

// ---- A: plain room (composer / preview / drafts / quote-into-dispatch)
{
  const dir = 'D:\\work\\_room-test\\cp2\\输出';
  const f = base('room-test-cp2', dir);
  seed('room-test-cp2', f, dir);
}

// ---- B: completed 派活 1 → executor reuse option
{
  const dir = 'D:\\work\\_room-test\\cp2-done\\输出';
  const f = base('room-test-cp2-done', dir);
  const impl = f.push({ event: 'host_message', kind: 'implement', to: ['x1'], text: '把版本.txt 里的数字改一个', attachments: [] });
  f.push({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, executor: EXEC('x1'), verifier: 'p1', note: '', sheet_sections: [], flow: 'task', host_seq: impl.seq, quote_seqs: [] });
  f.push({ event: 'participant_created', participant_id: 'x1', agent_id: 'agent-x1', provider: 'codex', model: null, mode: 'auto', title: 'Codex', role: 'executor', relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'execute_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'aaaa' }] }, relay_id: 'r1' });
  f.push({ event: 'lock_acquired', project_key: 'cp2-done', relay_id: 'r1' });
  const d = turn(f, 'x1', 'r1', 'execute', '<<<交付说明>>>\n把版本.txt 里的 1 改成了 2\n<<<交付说明结束>>>');
  f.push({ event: 'artifact_written', kind: 'delivery', version: 1, artifacts: [{ path: 'D:\\work\\_room-test\\cp2-done\\输出\\派活-1\\交付说明.md', sha256: 'd1' }], sheet_version: null, missing_sections: [], source_seq: d.seq, relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'verify_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'bbbb' }] }, relay_id: 'r1' });
  const v = turn(f, 'p1', 'r1', 'verify', '<<<验收报告>>>\n结论：通过\n\n## 用例结果\n- 数字被改了一个 · 通过\n<<<验收报告结束>>>');
  f.push({ event: 'artifact_written', kind: 'verify_report', version: 1, artifacts: [{ path: 'D:\\work\\_room-test\\cp2-done\\输出\\派活-1\\验收报告.md', sha256: 'v1' }], sheet_version: null, missing_sections: [], source_seq: v.seq, relay_id: 'r1' });
  f.push({ event: 'relay_node', relay_id: 'r1', node: 'closed', text: '派活 1 完成：验收通过。', outcome: 'completed', verdict: { passed: true, failures: 0 } });
  f.push({ event: 'lock_released', project_key: 'cp2-done', relay_id: 'r1' });
  f.push({ event: 'relay_closed', relay_id: 'r1', outcome: 'completed', verdict: { passed: true, failures: 0 }, reason: '验收通过' });
  seed('room-test-cp2-done', f, dir);
}

// ---- C: closed pre-0.7 relay → read-only legacy card (T154)
{
  const dir = 'D:\\work\\_room-test\\cp2-legacy\\输出';
  const f = base('room-test-cp2-legacy', dir);
  f.push({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: 'p1', executor: EXEC('x1'), verifier: 'p2', note: '', sheet_sections: [] });
  f.push({ event: 'participant_created', participant_id: 'x1', agent_id: 'agent-x1', provider: 'codex', model: null, mode: 'auto', title: 'Codex', role: 'executor', relay_id: 'r1' });
  const sheetTurn = turn(f, 'p1', 'r1', 'sheet', '<<<指令单>>>\n## 目标\n改一个字符\n\n## 验收标准\n改动可见\n<<<指令单结束>>>');
  const sheetArt = { path: 'D:\\work\\_room-test\\cp2-legacy\\输出\\接力-1\\指令单 v1.md', sha256: 's1' };
  f.push({ event: 'artifact_written', kind: 'sheet', version: 1, artifacts: [sheetArt], sheet_version: null, missing_sections: [], source_seq: sheetTurn.seq, relay_id: 'r1' });
  f.push({ event: 'gate_confirmed', gate: 'sheet', version: 1, artifacts: [sheetArt], approved_version: 1, ack_missing_sections: [], note: '', relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'execute_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'aaaa' }] }, relay_id: 'r1' });
  f.push({ event: 'lock_acquired', project_key: 'cp2-legacy', relay_id: 'r1' });
  const del = turn(f, 'x1', 'r1', 'execute', '<<<交付说明>>>\n改完了那个字符\n<<<交付说明结束>>>');
  f.push({ event: 'artifact_written', kind: 'delivery', version: 1, artifacts: [{ path: 'D:\\work\\_room-test\\cp2-legacy\\输出\\接力-1\\交付说明 · 第 1 轮.md', sha256: 'd1' }], sheet_version: 1, missing_sections: [], source_seq: del.seq, relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'verify_before', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'bbbb' }] }, relay_id: 'r1' });
  const rep = turn(f, 'p2', 'r1', 'verify', '<<<验收报告>>>\n结论：通过\n\n## 用例结果\n- 字符已改 · 通过\n<<<验收报告结束>>>');
  const repArt = { path: 'D:\\work\\_room-test\\cp2-legacy\\输出\\接力-1\\验收报告 · 第 1 轮.md', sha256: 'r1' };
  f.push({ event: 'artifact_written', kind: 'verify_report', version: 1, artifacts: [repArt], sheet_version: 1, missing_sections: [], source_seq: rep.seq, relay_id: 'r1' });
  f.push({ event: 'code_state', phase: 'verify_after', round: 1, state: { kind: 'files', files: [{ path: '版本.txt', sha256: 'bbbb' }] }, relay_id: 'r1' });
  f.push({ event: 'gate_confirmed', gate: 'close', version: null, artifacts: [repArt], approved_version: null, ack_missing_sections: [], note: '', outcome: 'accepted', relay_id: 'r1' });
  f.push({ event: 'lock_released', project_key: 'cp2-legacy', relay_id: 'r1' });
  f.push({ event: 'relay_node', relay_id: 'r1', node: 'closed', text: '实施接力 1 验收通过，主持人决定采纳。', outcome: 'accepted' });
  f.push({ event: 'relay_closed', relay_id: 'r1', outcome: 'accepted', note: '验收通过' });
  seed('room-test-cp2-legacy', f, dir);
}

// ---- D: interrupted 派活 → bad-section card (board 5 states, T152 visuals)
{
  const dir = 'D:\\work\\_room-test\\cp2-bad\\输出';
  const f = base('room-test-cp2-bad', dir);
  const impl = f.push({ event: 'host_message', kind: 'implement', to: ['x1'], text: '去改项目里的一个文件', attachments: [] });
  f.push({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, executor: EXEC('x1'), verifier: 'p1', note: '', sheet_sections: [], flow: 'task', host_seq: impl.seq, quote_seqs: [] });
  f.push({ event: 'participant_created', participant_id: 'x1', agent_id: 'agent-x1', provider: 'codex', model: null, mode: 'auto', title: 'Codex', role: 'executor', relay_id: 'r1' });
  f.push({ event: 'lock_acquired', project_key: 'cp2-bad', relay_id: 'r1' });
  const mid = messageIdFor(f.roomId, f.lastSeq + 1);
  f.push({ event: 'dispatch_queued', participant_id: 'x1', agent_id: 'agent-x1', messageId: mid, kind: 'execute', delivery: 'default', round: 1, counts_round: false, text: '执行包', cc_seqs: [], provider: 'codex', model: null, mode: 'auto', template_version: 1, prompt_version: 1, relay_id: 'r1', relay_step: 'execute' });
  f.push({ event: 'dispatch_accepted', participant_id: 'x1', messageId: mid, delivery_state: 'accepted' });
  f.push({ event: 'interrupt_requested', participant_id: 'x1', messageId: mid, reason: '主持人中断', error: null, relay_id: 'r1' });
  f.push({ event: 'turn_canceled', participant_id: 'x1', agent_id: 'agent-x1', messageId: mid, reason: 'interrupted', run_ms: 5000, wait_ms: 0, relay_id: 'r1' });
  f.push({ event: 'interrupt_confirmed', participant_id: 'x1', relay_id: 'r1' });
  f.push({ event: 'relay_node', relay_id: 'r1', node: 'closed', text: '派活 1 已中断：主持人中断。它的后台命令可能仍在运行。', outcome: 'interrupted', reason: '主持人中断' });
  f.push({ event: 'lock_released', project_key: 'cp2-bad', relay_id: 'r1' });
  f.push({ event: 'relay_closed', relay_id: 'r1', outcome: 'interrupted', reason: '主持人中断' });
  seed('room-test-cp2-bad', f, dir);
}

console.log(`data home: ${dataHome()}`);
