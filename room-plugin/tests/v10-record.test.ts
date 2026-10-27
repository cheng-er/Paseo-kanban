// T400 (R400): records written by 0.7.0, 0.7.1, 0.8.0 and 0.9.0 — produced by those versions' own
// engines (tests/helpers/legacy-builds.ts) — with a discussion participant as verifier, a resident
// recorder session and dispatches left in progress, load, fold, validate, re-render, build a view and
// summarize under 0.10. The new lines and fields are optional and checked when present.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanupTestPaths, tempHome, type FakeDaemon } from './helpers/fake.ts';
import { legacyBuild, LEGACY_BUILDS, LEGACY_09, type LegacyVersion } from './helpers/legacy-builds.ts';
import { RoomFixture } from './helpers/room-fixture.ts';
import { events } from './helpers/task.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { foldEvents, type RoomState } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView, summarizeRoom } from '../shared/core/view.ts';

/** Everything 0.10 does with a record it did not write. */
function underCurrent(all: RoomEvent[]): RoomState {
  const state = foldEvents(all);
  assert.deepEqual(validateEvents(all), [], '校验无报错');
  assert.ok(renderRoomMarkdown(all).length > 10, '能再生');
  buildTalkView(state, null, () => 'idle', state.lastTs, 4000);
  summarizeRoom(state, null);
  return state;
}

const VERSIONS = [...Object.keys(LEGACY_BUILDS), ...Object.keys(LEGACY_09)] as LegacyVersion[];

/** The fake daemon adds one read tool call per turn; the recorder check counts tools. */
function noToolsForRecorder(daemon: { readReply: FakeDaemon['readReply']; agents: FakeDaemon['agents'] }) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

for (const version of VERSIONS) {
  test(`T400 ${version}: participant verifier, resident recorder and dispatches in progress load under 0.10`, async () => {
    const { task: old, FakeDaemon: OldFakeDaemon } = await legacyBuild(version);
    const env = tempHome();
    const daemon = new OldFakeDaemon();
    daemon.responder = old.taskResponder();
    noToolsForRecorder(daemon);
    const legacy = old.service(daemon);
    try {
      // A: a summary by the resident recorder, a dispatch verified by a participant, then closed.
      const a = legacy.createRoom(old.spec(env.project, { shortName: 'room-test-v10-a' }));
      await old.open(legacy, a, '题目：回传走哪条路？');
      old.act(legacy, a, 'summary_update');
      await old.drive(legacy, a, () => old.idle(a));
      old.act(legacy, a, 'task_start', { text: '把 relay-test.txt 改成 b', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
      await old.closedRelay(legacy, a);
      old.act(legacy, a, 'abandon');
      await old.drive(legacy, a, () => Boolean(a.state.closed));

      // B1: the execute package is queued, nothing sent. B2: the verify package is queued for the
      // participant verifier. Each has a service of its own (a tick drives every room of its store)
      // and a project of its own (B1 holds its project's lock).
      const b1svc = old.service(daemon);
      const b1 = b1svc.createRoom(old.spec(env.project, { shortName: 'room-test-v10-b1' }));
      await old.open(b1svc, b1);
      old.act(b1svc, b1, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
      await b1svc.stop();
      const project2 = `${env.project}-b2`;
      fs.mkdirSync(project2);
      cleanupTestPaths(project2);
      const b2 = legacy.createRoom(old.spec(project2, { shortName: 'room-test-v10-b2' }));
      await old.open(legacy, b2);
      old.act(legacy, b2, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
      await old.drive(legacy, b2, () => Object.values(b2.state.dispatches).some(d => d.relayStep === 'verify'));
      await legacy.stop();

      for (const room of [a, b1, b2]) {
        const all = events(room);
        assert.equal((all[0] as { plugin_version?: string }).plugin_version, version, `记录确实由 ${version} 写出`);
        const state = underCurrent(all);
        for (const relay of state.relays) {
          assert.equal(relay.verifierSession, 'participant', '旧派活的验收方是讨论参与者');
          assert.ok(state.participants.some(p => p.participant_id === relay.verifier), '验收方是讨论参与者');
        }
        assert.equal(state.briefs.length, 0, '旧记录没有简报');
        assert.ok(state.recorder && state.recorder.retiredAgentIds.length === 0);
      }
      const sa = foldEvents(events(a));
      assert.ok(sa.summaries.length >= 1 && sa.recorder!.agentId, '常驻记录员写过摘要');
      const sb1 = foldEvents(events(b1));
      assert.ok(Object.values(sb1.dispatches).some(d => d.relayStep === 'execute' && d.phase === 'queued'), 'B1 的执行包还在排队');
      const sb2 = foldEvents(events(b2));
      const verify = Object.values(sb2.dispatches).find(d => d.relayStep === 'verify')!;
      assert.equal(verify.phase, 'queued', 'B2 的验收包还在排队');
      assert.equal(verify.participantId, sb2.relays[0].verifier, '验收包发给参与者验收方');
    } finally { await legacy.stop(); env.cleanup(); }
  });
}

test('T400 new lines: fields checked when present, versions and participants validated', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan' }, { provider: 'codex', mode: 'auto' }] });
  const { hostSeq } = fx.ask(['p1', 'p2'], '题目');
  fx.push({ event: 'brief_written', version: 1, path: 'D:\\x\\项目简报.md', sha256: 'a', pins: [], summary_revision: null, opening_seq: hostSeq });
  fx.push({ event: 'intro_regive_requested', participant_id: 'p2', request_id: 'r-1' });
  const verifier = { participant_id: 'v1', provider: 'claude', model: null, mode: 'default', thinking: null, label: 'Claude', write: 'unknown' as const, resume: 'native' as const, env: {} };
  const implement = fx.push({ event: 'host_message', kind: 'implement', to: ['x1'], text: '改一个字符', attachments: [] });
  fx.push({
    event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, verifier: 'v1', note: '', sheet_sections: [], flow: 'task', host_seq: implement.seq, quote_seqs: [],
    executor: { participant_id: 'x1', provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct', resume: 'native', env: {}, joined: false, reused_from: null },
    verifier_session: 'fresh', verifier_spec: verifier,
  });
  fx.push({ event: 'brief_written', version: 2, path: 'D:\\x\\项目简报.md', sha256: 'b', pins: [], summary_revision: null, opening_seq: hostSeq });
  assert.deepEqual(validateEvents(fx.events), [], '合法的新行无报错');
  const s = fx.state;
  assert.equal(s.relays[0].verifierSession, 'fresh');
  assert.equal(s.executors.find(p => p.participant_id === 'v1')?.role, 'verifier', '新开的验收方记在执行方一类，角色 verifier');
  assert.equal(s.briefs.map(b => b.version).join(','), '1,2');
  assert.equal(s.participants[1].regiveSeq, s.participants[1].introResetSeq);
  assert.ok(s.participants[1].regiveSeq > 0);
  assert.ok(renderRoomMarkdown(fx.events).includes('项目简报第 2 版'));

  // Broken variants, one issue each.
  const broken = (mutate: (fx: RoomFixture) => void, pattern: RegExp) => {
    const f = new RoomFixture({ participants: [{ provider: 'claude', mode: 'plan' }, { provider: 'codex', mode: 'auto' }] });
    const q = f.ask(['p1', 'p2'], '题目');
    f.push({ event: 'brief_written', version: 1, path: 'p', sha256: 'a', pins: [], summary_revision: null, opening_seq: q.hostSeq });
    mutate(f);
    const issues = validateEvents(f.events).map(i => i.message);
    assert.ok(issues.some(m => pattern.test(m)), `应报 ${pattern}：${issues.join(' | ')}`);
  };
  broken(f => f.push({ event: 'brief_written', version: 3, path: 'p', sha256: 'c', pins: [], summary_revision: null, opening_seq: null }), /项目简报版本不连续/);
  broken(f => f.push({ event: 'brief_written', version: 2, path: 'p', sha256: 'c', pins: [], summary_revision: 7, opening_seq: null }), /摘要第 7 版不存在/);
  broken(f => f.push({ event: 'intro_regive_requested', participant_id: 'recorder', request_id: 'r' }), /不是讨论参与者/);
  broken(f => {
    f.push({ event: 'participant_removed', participant_id: 'p1', reason: 'test' });
    f.push({ event: 'intro_regive_requested', participant_id: 'p1', request_id: 'r' });
  }, /已被移出/);
  const startWith = (f: RoomFixture, extra: Record<string, unknown>) => {
    const host = f.push({ event: 'host_message', kind: 'implement', to: ['x1'], text: '改', attachments: [] });
    f.push({
      event: 'relay_started', relay_id: 'r1', n: 1, basis: null, writer: null, verifier: 'v1', note: '', sheet_sections: [], flow: 'task', host_seq: host.seq, quote_seqs: [],
      executor: { participant_id: 'x1', provider: 'codex', model: null, mode: 'auto', label: 'Codex', write: 'direct', resume: 'native', env: {}, joined: false, reused_from: null },
      ...extra,
    } as never);
  };
  broken(f => startWith(f, { verifier_session: 'fresh' }), /没有 verifier_spec/);
  broken(f => startWith(f, { verifier_session: 'fresh', verifier_spec: { ...verifier, provider: 'codex', label: 'Codex' } }), /验收方要换一家/);
  broken(f => startWith(f, { verifier_session: 'fresh', verifier_spec: { ...verifier, participant_id: 'v9' } }), /不一致/);
  broken(f => startWith(f, { verifier_session: 'participant' }), /v1 不是讨论参与者/);
});
