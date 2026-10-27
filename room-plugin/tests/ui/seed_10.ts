// 0.10 seeds (T410): one room written straight into the plugin data home, so the real-shell harness can
// draw the 0.10 screens without live sessions. No participant session is ever created: the discussion
// participants never had one, the executors keep agent_id null, and the one verifier session with an
// id (派活 1, a session of its own) is already archived on the record, so the worker leaves it alone.
//   room-test-10-a   the opening to both, answered; a pinned constraint; a summary (资料 · 项目简报);
//                    派活 1 — Codex executes, verified by a Claude session of its own, 「是否重跑了用例：是」, 1 项不符;
//                    派活 2 — Claude executes, verified by 参与者乙 (Codex), 「是否重跑了用例：否（…）」, 通过.
// The worker writes 项目简报.md and its brief_written line when it loads the room.
// Run after install-room-plugin.ps1:  node tests\ui\seed_10.ts   (then reload the plugin)
import fs from 'node:fs';
import path from 'node:path';
import { RoomFixture } from '../helpers/room-fixture.ts';
import { foldEvents, participant } from '../../shared/core/state.ts';
import { messageIdFor } from '../../shared/core/record.ts';
import { roomsDir, writeAtomic } from '../../server/store.ts';
import { dataHome } from '../../server/config.ts';
import { validateEvents } from '../../shared/core/validate.ts';

const ROOT = process.env.ROOM_TEST_WORK ? path.join(process.env.ROOM_TEST_WORK,'10-ui') : 'D:\\work\\_room-test\\10-ui';
const Q1 = 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？各说理由。';
const PIN = '约束：只改 tools\\relay 目录，不动别处；新建的文件第一行写 // room-test。';

function fixture(shortName: string, n: number) {
  const dir = path.join(ROOT, shortName.replace(/^room-test-10-/, ''));
  const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', label: 'Claude' }, { provider: 'codex', mode: 'auto', label: 'Codex' }], shortName, projectDir: dir });
  (f as { roomId: string }).roomId = `88888888-0000-4000-8000-0000000010${String(n).padStart(2, '0')}`;
  (f as unknown as { clock: number }).clock = Date.now() - 60 * 60_000;
  const created = f.events[0] as unknown as { record_dir: string; room_id: string; recorder: Record<string, unknown>; plugin_version: string };
  created.record_dir = path.join(dir, '输出');
  created.room_id = f.roomId;
  created.plugin_version = '0.10.0';
  created.recorder = { provider: 'claude', model: null, mode: 'plan', label: 'Claude', write: 'readonly', resume: 'native', env: {} };
  (f.events[1] as { room_id?: string }).room_id = f.roomId;
  return { f, dir };
}

/** One relay turn: queued, accepted, answered. */
function relayTurn(f: RoomFixture, pid: string, relayId: string, step: 'execute' | 'verify', text: string) {
  const p = participant(f.state, pid)!;
  const mid = messageIdFor(f.roomId, f.lastSeq + 1);
  f.push({ event: 'dispatch_queued', participant_id: pid, agent_id: p.agentId, messageId: mid, kind: step, delivery: 'default', round: 1, counts_round: false, text: `【派活】${relayId} ${step} 包`, cc_seqs: [], provider: p.provider, model: null, mode: p.mode, template_version: 1, prompt_version: 1, relay_id: relayId, relay_step: step });
  f.push({ event: 'dispatch_accepted', participant_id: pid, messageId: mid, delivery_state: 'accepted' });
  return f.push({ event: 'turn_completed', participant_id: pid, agent_id: p.agentId, messageId: mid, text, tools: { count: 3, files: [] }, parse: { ok: true, fields: {} }, usage: { tokens: 1200, source: 'reported' }, run_ms: 95_000, wait_ms: 0 });
}

function task(f: RoomFixture, dir: string, o: { n: number; text: string; executor: { provider: string; mode: string; label: string; write: 'direct' }; fresh: boolean; verifier: string; report: string; passed: boolean; failures: number; file: string }) {
  const relayId = `r${o.n}`;
  const xid = `x${o.n}`;
  const impl = f.push({ event: 'host_message', kind: 'implement', to: [xid], text: o.text, attachments: [] });
  const spec = { participant_id: `v${o.n}`, provider: 'claude', model: null, mode: 'default', thinking: null, label: 'Claude', write: 'unknown' as const, resume: 'native' as const, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' } };
  f.push({ event: 'relay_started', relay_id: relayId, n: o.n, basis: null, writer: null,
    executor: { participant_id: xid, provider: o.executor.provider, model: null, mode: o.executor.mode, thinking: null, label: o.executor.label, write: o.executor.write, resume: 'native', env: {}, joined: false, reused_from: null },
    verifier: o.fresh ? spec.participant_id : o.verifier, note: '', sheet_sections: [], flow: 'task', host_seq: impl.seq, quote_seqs: [],
    verifier_session: o.fresh ? 'fresh' : 'participant', ...(o.fresh ? { verifier_spec: spec } : {}) });
  f.push({ event: 'participant_created', participant_id: xid, agent_id: null, provider: o.executor.provider, model: null, mode: o.executor.mode, title: `派活 ${o.n} · 执行 · [讨论室] room-test`, role: 'executor', relay_id: relayId });
  f.push({ event: 'code_state', phase: 'execute_before', round: 1, state: { kind: 'files', files: [] }, relay_id: relayId });
  f.push({ event: 'lock_acquired', project_key: `10-ui-${o.n}`, relay_id: relayId });
  const d = relayTurn(f, xid, relayId, 'execute', `<<<交付说明>>>\n## 改动清单\n- 新建 ${o.file}\n## 自测结果\n跑了 node --test\n## 假设与遗留\n无\n<<<交付说明结束>>>`);
  f.push({ event: 'artifact_written', kind: 'delivery', version: 1, artifacts: [{ path: `${dir}\\输出\\派活-${o.n}\\交付说明.md`, sha256: `d${o.n}` }], sheet_version: null, missing_sections: [], source_seq: d.seq, relay_id: relayId });
  f.push({ event: 'code_state', phase: 'verify_before', round: 1, state: { kind: 'files', files: [{ path: o.file, sha256: `f${o.n}` }] }, relay_id: relayId });
  if (o.fresh) f.push({ event: 'participant_created', participant_id: spec.participant_id, agent_id: `agent-10a-v${o.n}`, provider: 'claude', model: null, mode: 'default', title: `派活 ${o.n} · 验收 · [讨论室] room-test-10-a`, role: 'verifier', relay_id: relayId });
  const v = relayTurn(f, o.fresh ? spec.participant_id : o.verifier, relayId, 'verify', `<<<验收报告>>>\n${o.report}\n<<<验收报告结束>>>`);
  f.push({ event: 'artifact_written', kind: 'verify_report', version: 1, artifacts: [{ path: `${dir}\\输出\\派活-${o.n}\\验收报告.md`, sha256: `v${o.n}` }], sheet_version: null, missing_sections: [], source_seq: v.seq, relay_id: relayId });
  const verdict = { passed: o.passed, failures: o.failures };
  f.push({ event: 'relay_node', relay_id: relayId, node: 'closed', text: o.passed ? `派活 ${o.n} 完成：验收通过。` : `派活 ${o.n} 验收未通过：${o.failures} 项不符。`, outcome: 'completed', verdict });
  f.push({ event: 'lock_released', project_key: `10-ui-${o.n}`, relay_id: relayId });
  f.push({ event: 'relay_closed', relay_id: relayId, outcome: 'completed', verdict, reason: o.passed ? '验收通过' : '验收未通过' });
  // The dispatch's own verifier session is archived once the dispatch ends (R403).
  if (o.fresh) f.push({ event: 'sessions_archived', agent_ids: [`agent-10a-v${o.n}`], reason: 'relay_done', failed: [] });
}

function seed(f: RoomFixture, dir: string) {
  const recordDir = path.join(dir, '输出');
  fs.mkdirSync(recordDir, { recursive: true });
  const issues = validateEvents(f.events);
  if (issues.length) throw new Error(`${f.roomId}: ${JSON.stringify(issues.slice(0, 3))}`);
  fs.writeFileSync(path.join(recordDir, 'room.jsonl'), f.events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const state = foldEvents(f.events);
  const snapshot = { last_seq: state.lastSeq, room_id: f.roomId, record_dir: recordDir, short_name: state.shortName, template: state.template, updated_at: state.lastTs, state };
  writeAtomic(path.join(roomsDir(), `${f.roomId}.json`), JSON.stringify(snapshot));
  console.log(`seeded ${state.shortName} seq=${state.lastSeq}`);
}

{
  const { f, dir } = fixture('room-test-10-a', 1);
  const q1 = f.ask(['p1', 'p2'], Q1);
  f.freeze(q1.batchId);
  f.answer(q1.batchId, { p1: '倾向 SFTP 回传：隧道已经通了，中文路径也验证过；补一个「完成标记」文件，A 端看到它再取结果。', p2: '倾向中继推送：结果都很小、又要及时；SFTP 靠轮询有延迟，断线时还容易留下半截文件。' });
  const pinMsg = f.ask(['p1', 'p2'], PIN);
  f.freeze(pinMsg.batchId);
  const acks = f.answer(pinMsg.batchId, { p1: '收到。', p2: '收到。' });
  f.pin(pinMsg.hostSeq);
  f.summary(Math.max(...Object.values(acks)), '## 已定\n- 结果回传走 SFTP，传完写「完成标记」文件，A 端只认有标记的结果。\n- 只改 tools\\relay 目录。\n## 待定\n- 断线重传的次数与间隔。');
  task(f, dir, { n: 1, text: '在 tools\\relay\\math.js 里加 triple(n)，并在 math.test.js 里加一条用例。验收标准：node --test 全部通过。', executor: { provider: 'codex', mode: 'auto', label: 'Codex', write: 'direct' }, fresh: true, verifier: 'v1',
    report: '结论：1 项不符\n是否重跑了用例：是\n## 用例结果\n- 1 triple 用例：通过\n- 2 全部用例通过：不符：legacy.test.js 的加法用例失败（2+3 得到 -1）\n## 遗漏与回归\n无', passed: false, failures: 1, file: 'tools/relay/math.js' });
  task(f, dir, { n: 2, text: '在 tools\\relay 里新建 greet.js，导出 greet(name)，返回「你好，」加上 name。', executor: { provider: 'claude', mode: 'acceptEdits', label: 'Claude', write: 'direct' }, fresh: false, verifier: 'p2',
    report: '结论：通过\n是否重跑了用例：否（项目里没有针对 greet.js 的用例，只读了代码）\n## 用例结果\n- 1 greet.js 存在并导出 greet：通过\n- 2 第一行是 // room-test：通过\n## 遗漏与回归\n无', passed: true, failures: 0, file: 'tools/relay/greet.js' });
  seed(f, dir);
}
console.log(`data home: ${dataHome()}`);
