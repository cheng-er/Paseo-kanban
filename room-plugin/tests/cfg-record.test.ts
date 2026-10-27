// 0.8 (R200 / T300): the new config/archive record fields and events — fold behavior, the
// per-event validation rules, and that every forged-bad line reports a numbered issue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomFixture } from './helpers/room-fixture.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { configAt, configEquals, participant } from '../shared/core/state.ts';
import type { RoomEvent } from '../shared/core/record.ts';

function issues(events: RoomEvent[]): string[] {
  return validateEvents(events).map(i => `L${i.line}: ${i.message}`);
}

function create(fx: RoomFixture, pid: string, agent: string, cfg: { model?: string | null; mode?: string | null; thinking?: string | null } = {}) {
  const p = participant(fx.state, pid)!;
  fx.push({
    event: 'participant_created', participant_id: pid, agent_id: agent, provider: p.provider,
    model: cfg.model ?? p.model, mode: cfg.mode ?? p.mode, thinking: cfg.thinking ?? p.thinking ?? null, title: `[t] ${pid}`,
  });
}

function change(fx: RoomFixture, pid: string, cfg: { model: string | null; thinking: string | null; mode: string | null }, previous?: { model: string | null; thinking: string | null; mode: string | null }) {
  const prev = previous ?? { ...participant(fx.state, pid)!.configExpected };
  fx.push({ event: 'participant_config_changed', participant_id: pid, model: cfg.model, thinking: cfg.thinking, mode: cfg.mode, previous: prev, request_id: `req-${fx.lastSeq + 1}` });
}

function apply(fx: RoomFixture, pid: string, agent: string, cfg: { model: string | null; thinking: string | null; mode: string | null }) {
  fx.push({ event: 'participant_config_applied', participant_id: pid, agent_id: agent, model: cfg.model, thinking: cfg.thinking, mode: cfg.mode, notice: null });
}

test('T300 happy path: created/thinking folds, changed→applied drives expected vs applied, replies backtrack config', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', model: 'fable-5.1', thinking: 'medium' }, { provider: 'codex', mode: 'auto' }] });
  create(fx, 'p1', 'agent-p1');
  create(fx, 'p2', 'agent-p2');
  create(fx, 'recorder', 'agent-rec');
  let p = participant(fx.state, 'p1')!;
  assert.deepEqual(p.configExpected, { model: 'fable-5.1', thinking: 'medium', mode: 'plan' });
  assert.deepEqual(p.configApplied, p.configExpected, 'created session starts aligned');

  const { batchId } = fx.ask(['p1'], 'q1');
  fx.freeze(batchId);
  const reply1 = fx.answer(batchId, {}).p1;
  assert.deepEqual(configAt(participant(fx.state, 'p1')!, reply1), { model: 'fable-5.1', thinking: 'medium', mode: 'plan' });

  const next = { model: 'opus-5', thinking: 'high', mode: 'plan' };
  change(fx, 'p1', next);
  p = participant(fx.state, 'p1')!;
  assert.deepEqual(p.configExpected, next);
  assert.notDeepEqual(p.configApplied, next, 'applied still the old config until aligned');
  assert.ok(!configEquals(p.configExpected, p.configApplied));

  apply(fx, 'p1', 'agent-p1', next);
  p = participant(fx.state, 'p1')!;
  assert.deepEqual(p.configApplied, next);
  assert.ok(configEquals(p.configExpected, p.configApplied));

  const { batchId: b2 } = fx.ask(['p1'], 'q2');
  fx.freeze(b2);
  const reply2 = fx.answer(b2, {}).p1;
  assert.deepEqual(configAt(participant(fx.state, 'p1')!, reply2), next, 'new reply carries the applied config');
  assert.deepEqual(configAt(participant(fx.state, 'p1')!, reply1), { model: 'fable-5.1', thinking: 'medium', mode: 'plan' }, 'old reply keeps its config');

  fx.push({ event: 'room_closed', outcome: 'finished', sessions: 'archived' });
  assert.equal(fx.state.closed?.sessions, 'archived');
  fx.push({ event: 'sessions_archived', agent_ids: ['agent-p1', 'agent-p2', 'agent-rec'], reason: 'room_closed', failed: null });
  assert.ok(participant(fx.state, 'p1')!.archived && participant(fx.state, 'p2')!.archived && participant(fx.state, 'recorder')!.archived);
  assert.deepEqual(issues(fx.events), [], 'clean record validates');

  // A reopened room + a normal send auto-retrieves the archived session.
  fx.push({ event: 'room_reopened', note: 'n', previous_outcome: 'finished', request_id: 'req-reopen' });
  const { batchId: b3 } = fx.ask(['p1'], 'q3');
  fx.freeze(b3);
  fx.accept('p1');
  assert.equal(participant(fx.state, 'p1')!.archived, false, 'dispatch_accepted clears archived');
  assert.deepEqual(issues(fx.events), []);
});

test('T300 forged lines: each new event reports a numbered issue', () => {
  const base = () => {
    const fx = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan' }, { provider: 'codex', mode: 'auto' }] });
    create(fx, 'p1', 'agent-p1');
    create(fx, 'p2', 'agent-p2');
    return fx;
  };

  // changed for a removed participant
  {
    const fx = base();
    fx.push({ event: 'participant_removed', participant_id: 'p1', reason: '主持人移出' });
    change(fx, 'p1', { model: 'x', thinking: 'high', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('已被移出')));
  }
  // changed for an executor (relay_started executor is not a discussion participant)
  {
    const fx = base();
    const host = fx.push({ event: 'host_message', kind: 'implement', to: [], text: '干活', attachments: [] });
    fx.push({ event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, executor: { participant_id: 'x1', provider: 'codex', model: null, mode: 'auto', thinking: 'high', label: 'Codex', write: 'direct', resume: 'native', env: {}, joined: true, reused_from: null }, verifier: 'p2', note: '', sheet_sections: [], flow: 'task', host_seq: host.seq, quote_seqs: [] });
    change(fx, 'x1', { model: null, thinking: 'high', mode: 'auto' }, { model: null, thinking: 'high', mode: 'auto' });
    assert.ok(issues(fx.events).some(m => m.includes('不是讨论参与者')));
  }
  // changed with a previous that does not match the folded expectation
  {
    const fx = base();
    change(fx, 'p1', { model: 'opus-5', thinking: 'high', mode: 'plan' }, { model: 'zzz', thinking: 'low', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('previous')));
  }
  // applied without a preceding changed
  {
    const fx = base();
    apply(fx, 'p1', 'agent-p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('participant_config_changed')));
  }
  // applied whose values differ from the expectation it must answer
  {
    const fx = base();
    change(fx, 'p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    apply(fx, 'p1', 'agent-p1', { model: 'fable-5.1', thinking: 'medium', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('期望配置')));
  }
  // applied naming an agent that is not this participant's session
  {
    const fx = base();
    change(fx, 'p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    apply(fx, 'p1', 'agent-zzz', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('不是这位参与者的会话')));
  }
  // applied for a participant that never had a session
  {
    const fx = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan' }] });
    change(fx, 'p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    apply(fx, 'p1', 'agent-p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('还没有会话')));
  }
  // sessions_archived with an agent the room never had
  {
    const fx = base();
    fx.push({ event: 'room_closed', outcome: 'finished', sessions: 'archived' });
    fx.push({ event: 'sessions_archived', agent_ids: ['agent-ghost'], reason: 'room_closed' });
    assert.ok(issues(fx.events).some(m => m.includes('不是这个房间的会话')));
  }
  // sessions_archived(room_closed) while the room is still open
  {
    const fx = base();
    fx.push({ event: 'sessions_archived', agent_ids: ['agent-p1'], reason: 'room_closed' });
    assert.ok(issues(fx.events).some(m => m.includes('还没有结束')));
  }
  // sessions_archived(participant_removed) for a participant that was never removed
  {
    const fx = base();
    fx.push({ event: 'sessions_archived', agent_ids: ['agent-p1'], reason: 'participant_removed' });
    assert.ok(issues(fx.events).some(m => m.includes('已移出')));
  }
  // config change after the room closed — plain after-close violation
  {
    const fx = base();
    fx.push({ event: 'room_closed', outcome: 'finished', sessions: 'kept' });
    change(fx, 'p1', { model: 'opus-5', thinking: 'high', mode: 'plan' });
    assert.ok(issues(fx.events).some(m => m.includes('不应再有')));
  }
  // sessions_archived.failed must name ids inside agent_ids
  {
    const fx = base();
    fx.push({ event: 'room_closed', outcome: 'finished', sessions: 'archived' });
    fx.push({ event: 'sessions_archived', agent_ids: ['agent-p1'], reason: 'room_closed', failed: [{ agent_id: 'agent-p2', error: 'x' }] });
    assert.ok(issues(fx.events).some(m => m.includes('不在 agent_ids')));
  }
});
