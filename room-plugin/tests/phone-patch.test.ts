// 0.9.1 phone patch, the parts that are data: T382 (R262) the room status while a swap is under way
// says 「X 在换新会话」, not 「在回答」; T383 (R263) every reason a participant cannot be asked is one
// sentence that starts with its name and has at most one 「：」.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomFixture } from './helpers/room-fixture.ts';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { act, drive, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { openStops, sayBlocker, swapProgress } from '../shared/core/context.ts';
import { RECORDER_ID } from '../shared/core/state.ts';
import { buildTalkView } from '../shared/core/view.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const view = (fx: RoomFixture) => buildTalkView(fx.state, null, () => undefined, fx.state.lastTs, 4000);
const two = () => new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }, { provider: 'codex', label: 'Codex' }], shortName: 'room-test-091' });
const colons = (s: string) => (s.match(/：/g) ?? []).length;

/** A room where Claude has just been told to swap (the reminder answered with 换新会话). */
function approved() {
  const fx = two();
  const q1 = fx.ask(['p1', 'p2'], '开场'); fx.freeze(q1.batchId); fx.answer(q1.batchId, { p1: 'a', p2: 'b' });
  fx.setTarget('p1');
  const hint = fx.push({ event: 'context_swap_suggested', participant_id: 'p1', used_tokens: 600000, max_tokens: 1000000, threshold: 600000 });
  return { fx, hint };
}

test('T382 while the summary for 换新会话 is being written the room says 「Claude 在换新会话」, and so does its cell', () => {
  const { fx, hint } = approved();
  fx.push({ event: 'stop_cleared', reason: 'context_swap_suggested', action: 'context_swap_now', stop_seq: hint.seq });
  assert.equal(swapProgress(fx.state, 'p1')?.phase, 'summary');
  const v = view(fx);
  assert.equal(v.status.label, 'Claude 在换新会话');
  assert.equal(v.status.tone, 'active');
  assert.equal(v.participants.find(x => x.id === 'p1')!.statusLabel, '换新会话中');
  assert.equal(v.participants.find(x => x.id === 'p2')!.statusLabel, '未创建', '另一家照旧');
});

test('T382 with Codex answering at the same time: 「Claude 在换新会话 · Codex 在回答」', () => {
  const { fx, hint } = approved();
  fx.push({ event: 'stop_cleared', reason: 'context_swap_suggested', action: 'context_swap_now', stop_seq: hint.seq });
  const q2 = fx.ask(['p2'], '问问 Codex', 'auto', [], { consult: true, fill: 'fill' });
  fx.freeze(q2.batchId);
  fx.accept('p2');
  assert.equal(view(fx).status.label, 'Claude 在换新会话 · Codex 在回答');
});

test('T382 on the engine: through both steps (写摘要 → 补上下文) the status never says Claude 在回答', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  daemon.responder = ((agent, text, id) => {
    if (agent.title.includes('记录员')) return { ...base(agent, text, id), delayMs: 400 };
    if (agent.provider === 'claude' && text.includes('用量')) return { reply: 'ok', usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: 650000, contextWindowMaxTokens: 1000000 } };
    return { ...base(agent, text, id), delayMs: 300 };
  }) as Responder;
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => { const r = await read(agentId, messageId, since); return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r; };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场');
    act(svc, room, 'set_target', { target: 'p1' });
    act(svc, room, 'say', { text: '用量拉高' });
    await drive(svc, room, () => openStops(room.state).some(s => s.reason === 'context_swap_suggested'));
    await drive(svc, room, () => idle(room));
    act(svc, room, 'context_swap_now', { stop_seq: openStops(room.state).find(s => s.reason === 'context_swap_suggested')!.seq });
    const seen = new Map<string, string>();
    await drive(svc, room, () => {
      const x = swapProgress(room.state, 'p1');
      if (x) seen.set(x.phase, buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000).status.label);
      return room.state.participants[0].rotated.length === 1 && idle(room);
    }, 10000);
    assert.deepEqual([...seen.keys()], ['summary', 'rebuild']);
    for (const [phase, label] of seen) assert.equal(label, 'Claude 在换新会话', phase);
    const after = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
    assert.equal(after.status.label, '等你发言', '新会话空闲后恢复');
    assert.notEqual(after.participants[0].statusLabel, '换新会话中');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T383 each reason a participant cannot be asked starts with its name and has at most one 「：」', () => {
  const said: string[] = [];
  const take = (fx: RoomFixture, pid: string, expect: string, live = false) => {
    const s = sayBlocker(fx.state, pid, live);
    assert.equal(s, expect);
    said.push(s!);
  };
  const { fx, hint } = approved();
  take(fx, RECORDER_ID, '记录员 不是讨论参与者');
  take(fx, 'p2', 'Codex 在 Paseo 里显示正在运行', true);
  take(fx, 'p1', 'Claude 的换会话提醒还没回答：先继续聊，或换新会话');
  fx.push({ event: 'stop_cleared', reason: 'context_swap_suggested', action: 'context_swap_now', stop_seq: hint.seq });
  take(fx, 'p1', 'Claude 正在换新会话，写好摘要、补完上下文再问它');
  fx.push({ event: 'stop', reason: 'context_swap_failed', message: '摘要没写成', detail: { blocking: true, participant_id: 'p1' } });
  take(fx, 'p1', 'Claude 的上下文换新停住了，先选重试或暂用旧会话');
  const q2 = fx.ask(['p2'], '再问 Codex');
  take(fx, 'p2', 'Codex 的上一个问题在等摘要更新');
  fx.freeze(q2.batchId);
  take(fx, 'p2', 'Codex 的上一条还没送达');
  const messageId = fx.accept('p2');
  take(fx, 'p2', 'Codex 还在回答上一个问题');
  fx.push({ event: 'interrupt_requested', participant_id: 'p2', messageId, reason: 'host', error: null });
  take(fx, 'p2', 'Codex 的中断还没确认');
  fx.push({ event: 'participant_removed', participant_id: 'p2', reason: 'host' });
  take(fx, 'p2', 'Codex 已移出房间');
  for (const s of said) {
    assert.ok(/^(Claude|Codex|记录员) /.test(s), s);
    assert.ok(colons(s) <= 1, s);
  }
});

test('T383 every sentence sayBlocker can return is built on the name, one 「：」 at most (all branches, from the source)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'shared/core/context.ts'), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf('export function sayBlocker(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const returns = body.split('\n').filter(l => /\breturn\b/.test(l)).map(l => l.slice(l.indexOf('return ') + 7).trim().replace(/;[^;]*$/, ''));
  assert.ok(returns.length >= 15, `找到 ${returns.length} 处 return`);
  for (const r of returns.filter(x => x !== 'null')) {
    assert.ok(r.startsWith('`${name} '), r);
    assert.ok(colons(r) <= 1, r);
  }
});
