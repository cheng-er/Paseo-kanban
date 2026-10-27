// T403 (R403): by default the verifier is a session of the dispatch — the other provider (Claude /
// Codex), its model and strength from a participant of that provider, Codex auto / Claude default,
// the requirements as its system prompt, one package, archived when the dispatch ends. The host can
// still pick a discussion participant (no constraint repeated); an old dispatch in progress ends the
// old way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTestPaths, FakeDaemon, tempHome } from './helpers/fake.ts';
import { legacyBuild } from './helpers/legacy-builds.ts';
import { act, closedRelay, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { freshVerifierSpec } from '../shared/core/relay.ts';
import { loadCapabilities, type CapabilityTable } from '../shared/core/templates.ts';
import { RoomFixture } from './helpers/room-fixture.ts';

const RULE = '独立重跑能验证交付的用例';
const RERUN = '是否重跑了用例';
const CONS = '约束：只改 relay-test.txt，CONS-V';
const CONS2 = '约束：别动 README，CONS-W';

type RoomArg = Parameters<typeof eventsOf>[0];
const verifyPackages = (room: RoomArg) => eventsOf(room, 'dispatch_queued').filter(e => e.relay_step === 'verify');

test('T403 default verifier: a fresh session of the other provider, configured from the room, archived when the dispatch ends', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: 'haiku-5', thinking: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }] }));
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: CONS });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room));

    act(svc, room, 'task_start', { text: '改 relay-test.txt DISPATCH-V', executor: { provider: 'codex', mode: 'auto' } });
    const started = eventsOf(room, 'relay_started').at(-1)!;
    assert.equal(started.verifier_session, 'fresh');
    assert.equal(started.verifier, 'v1');
    assert.deepEqual({ provider: started.verifier_spec?.provider, mode: started.verifier_spec?.mode, model: started.verifier_spec?.model }, { provider: 'claude', mode: 'default', model: 'haiku-5' }, 'Claude · default · 取房间里 Claude 参与者的模型');
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'completed');

    const v1 = room.state.executors.find(p => p.participant_id === 'v1')!;
    assert.equal(v1.role, 'verifier');
    const agent = daemon.agents.get(v1.agentId!)!;
    assert.ok(agent.systemPrompt?.includes(RULE) && agent.systemPrompt.includes(RERUN), '验收要求（含是否重跑了用例）进系统提示词');
    assert.equal(agent.mode, 'default');
    assert.match(agent.title, /派活 1 · 验收/);
    const [pkg] = verifyPackages(room);
    assert.equal(pkg.participant_id, 'v1');
    assert.equal(verifyPackages(room).length, 1, '只一包');
    for (const part of ['【派活】改 relay-test.txt DISPATCH-V', CONS, '【交付说明】', '【项目前后差异】']) assert.ok(pkg.text.includes(part), `包里有：${part}`);
    assert.ok(!pkg.text.includes(RULE), '验收要求不在包里');
    assert.ok(!eventsOf(room, 'participant_created').some(e => e.participant_id === 'p2' && e.agent_id !== room.state.participants[1].agentIds[0]), '讨论参与者没被拉去验收');

    // Archived once the dispatch ended.
    await drive(svc, room, () => room.state.sessionArchives.some(a => a.reason === 'relay_done'));
    const archived = room.state.sessionArchives.find(a => a.reason === 'relay_done')!;
    assert.deepEqual(archived.agentIds, [v1.agentId]);
    assert.ok(agent.archivedAt, 'Paseo 里归档了');
    assert.ok(room.state.executors.find(p => p.participant_id === 'v1')!.archived);
    for (let i = 0; i < 5; i++) await svc.tick();
    assert.equal(room.state.sessionArchives.filter(a => a.reason === 'relay_done').length, 1, '只归档一次');
    assert.ok(!room.state.executors.find(p => p.participant_id === 'v1')!.removed, '自己归档的会话不算移出');

    // Executor Claude → verifier Codex in auto.
    act(svc, room, 'task_start', { text: '再改一次', executor: { provider: 'claude', mode: 'acceptEdits' } });
    const s2 = eventsOf(room, 'relay_started').at(-1)!;
    assert.deepEqual({ id: s2.verifier, provider: s2.verifier_spec?.provider, mode: s2.verifier_spec?.mode }, { id: 'v2', provider: 'codex', mode: 'auto' });
    await closedRelay(svc, room);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T403 which provider and mode verify in a session of their own comes from the capability table, not the code', () => {
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'capabilities.json'), 'utf8');
  const loaded = loadCapabilities(source);
  assert.ok(loaded.ok);
  const state = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan', model: 'haiku-5' }, { provider: 'codex', mode: 'auto' }] }).state;
  const pick = (caps: CapabilityTable, executor: string) => { const s = freshVerifierSpec(state, caps, executor, 1); return s ? `${s.provider}/${s.mode}/${s.model}` : null; };
  assert.equal(pick(loaded.table, 'codex'), 'claude/default/haiku-5', 'Codex 执行 → Claude default，模型取房间里的 Claude');
  assert.equal(pick(loaded.table, 'claude'), 'codex/auto/null', 'Claude 执行 → Codex auto');
  assert.equal(pick(loaded.table, 'kimi'), 'claude/default/haiku-5', 'ACP 执行 → 表里第一家');
  // Take Claude's row away: a Codex executor has no other provider left, and the dispatch falls back to a participant.
  const raw = JSON.parse(source);
  delete raw.providers.claude.freshVerifier;
  const without = loadCapabilities(JSON.stringify(raw));
  assert.ok(without.ok);
  assert.equal(pick(without.table, 'codex'), null);
  raw.providers.claude.freshVerifier = { mode: 'nope', asksToRun: true };
  assert.match(String((loadCapabilities(JSON.stringify(raw)) as { error: string }).error), /freshVerifier\.mode「nope」不在 entries 里/);
  raw.providers.claude.freshVerifier = { mode: 'default', asksToRun: true };
  raw.providers.kimi.freshVerifier = { mode: 'plan', asksToRun: false };
  assert.match(String((loadCapabilities(JSON.stringify(raw)) as { error: string }).error), /ACP 接入，不能作新开的验收方/);
});

test('T403 the host picks a discussion participant: the old way, and constraints it holds are not repeated', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: CONS });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room));

    act(svc, room, 'task_start', { text: '第一次', executor: { provider: 'claude', mode: 'acceptEdits' }, verifier_session: 'participant', verifier: 'p2' });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.verifierSession, 'participant');
    const [first] = verifyPackages(room);
    assert.equal(first.participant_id, 'p2');
    assert.ok(!first.text.includes(CONS), '它早有了的约束不再给');
    assert.ok(first.text.includes(RULE), '参与者验收：包照旧（验收要求照给）');
    assert.equal(first.context?.role_rules, 'verifier');

    // A constraint it never received (asked of Claude only) is said once, as a change.
    act(svc, room, 'say', { to: ['p1'], text: CONS2 });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room));
    // 0.9 payload (no verifier_session, a verifier named) still means a participant.
    act(svc, room, 'task_start', { text: '第二次', executor: { provider: 'claude', mode: 'acceptEdits' }, verifier: 'p2' });
    await closedRelay(svc, room);
    const second = verifyPackages(room)[1];
    assert.equal(second.participant_id, 'p2');
    assert.ok(second.text.includes(`新增约束：${CONS2}`), '没收到过的约束补一句');
    assert.ok(!second.text.includes(CONS), '没变的约束不给');
    assert.ok(!room.state.sessionArchives.some(a => a.reason === 'relay_done'), '参与者的会话不归档');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T403 an old dispatch in progress (0.9.0) ends the old way under 0.10', async () => {
  const { task: old, FakeDaemon: OldFakeDaemon } = await legacyBuild('0.9.0');
  const env = tempHome();
  const daemon = new OldFakeDaemon();
  daemon.responder = old.taskResponder();
  const project2 = `${env.project}-b2`;
  fs.mkdirSync(project2);
  cleanupTestPaths(project2);
  try {
    // B1: execute queued; B2: verify queued for the participant verifier.
    const s1 = old.service(daemon);
    const b1 = s1.createRoom(old.spec(env.project, { shortName: 'room-test-v10-o1' }));
    await old.open(s1, b1);
    old.act(s1, b1, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await s1.stop();
    const s2 = old.service(daemon);
    const b2 = s2.createRoom(old.spec(project2, { shortName: 'room-test-v10-o2' }));
    await old.open(s2, b2);
    old.act(s2, b2, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    await old.drive(s2, b2, () => Object.values(b2.state.dispatches).some(d => d.relayStep === 'verify'));
    await s2.stop();
    const queuedVerify = Object.values(b2.state.dispatches).find(d => d.relayStep === 'verify')!;

    const fresh = service(daemon as unknown as FakeDaemon);
    fresh.store.loadAll(() => {});
    daemon.responder = taskResponder() as never;
    for (const id of [b1.id, b2.id]) {
      const room = fresh.store.get(id)!;
      const relay = await closedRelay(fresh, room);
      assert.equal(relay.verifierSession, 'participant', '旧派活仍由讨论参与者验收');
      assert.equal(relay.closed?.outcome, 'completed');
      const verifies = Object.values(room.state.dispatches).filter(d => d.relayStep === 'verify' && d.phase !== 'superseded');
      assert.equal(verifies.length, 1);
      assert.equal(verifies[0].participantId, relay.verifier);
      assert.ok(!room.state.executors.some(p => p.role === 'verifier'), '没有新开验收会话');
      if (id === b2.id) assert.equal(verifies[0].messageId, queuedVerify.messageId, '0.9 排好的验收包照原样发出');
      assert.deepEqual(validateEvents(events(room)), []);
    }
    await fresh.stop();
  } finally { env.cleanup(); }
});
