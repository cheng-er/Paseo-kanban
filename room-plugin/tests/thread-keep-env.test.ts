// 0.9 R243 (T356): a room ends (sessions archived) and is continued. Paseo would retrieve an
// archived session without its env, so a participant created with 「不加载用户级说明」 whose provider
// loses env on resume gets a new session (env and system prompt again) and a rebuild package; the
// old session is left archived and never sent to. Codex (no such switch) is retrieved as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, ROOT, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { shouldKeepUserConfig } from '../shared/core/flow.ts';

test('T356 continued after archiving: Claude gets a new session with env + system prompt and a rebuild; Codex is retrieved; the recorder gets a new session with the plain package; Grok is marked', async () => {
  const caps = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'capabilities.json'), 'utf8'));
  assert.equal(caps.userConfig.grok.nativeResumeKeepsEnv, false, 'Grok 能力表为 false');
  assert.equal(caps.userConfig.claude.nativeResumeKeepsEnv, false);

  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  // The fake adds one read tool call per turn; the recorder's summary must have none.
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场问题：结果怎么回传？');
    const [claude, codex] = room.state.participants;
    const oldClaude = claude.agentId!;
    const oldCodex = codex.agentId!;
    assert.equal(daemon.agents.get(oldClaude)!.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    act(svc, room, 'summary_update', {});
    await drive(svc, room, () => room.state.summaries.length === 1 && idle(room));
    const oldRecorder = room.state.recorder!.agentId!;

    act(svc, room, 'finish', { note: '先到这里' });
    // 0.10 (R404): the recorder's own session is archived after its summary (recorder_done); wait for the room's.
    await drive(svc, room, () => Boolean(room.state.closed) && room.state.sessionArchives.some(a => a.reason === 'room_closed'));
    assert.ok(daemon.agents.get(oldClaude)!.archivedAt && daemon.agents.get(oldCodex)!.archivedAt && daemon.agents.get(oldRecorder)!.archivedAt);
    svc.reopenRoom(room, '接着聊', 'req-reopen-t356');
    assert.ok(shouldKeepUserConfig(room.state.participants[0], svc.catalog.capabilities), 'Claude 已归档且开了开关');
    assert.ok(!shouldKeepUserConfig(room.state.participants[1], svc.catalog.capabilities), 'Codex 没开');
    const sendsBefore = daemon.agents.get(oldClaude)!.sends.length;

    act(svc, room, 'say', { text: '续接后问 Claude', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    const p1 = room.state.participants[0];
    assert.notEqual(p1.agentId, oldClaude, '新建会话');
    const fresh = daemon.agents.get(p1.agentId!)!;
    assert.equal(fresh.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1', '带 env');
    assert.equal(fresh.systemPrompt, svc.catalog.roles.talker.trim(), '带 systemPrompt');
    const rebuilt = eventsOf(room, 'participant_rebuilt').at(-1)!;
    assert.equal(rebuilt.reason, 'keep_user_config');
    const rebuild = eventsOf(room, 'dispatch_queued').filter(e => e.participant_id === 'p1' && e.kind === 'rebuild').at(-1)!;
    assert.equal(rebuild.agent_id, p1.agentId, '发的是重建包');
    assert.ok(rebuild.text.includes('以下是重建的上下文') && !rebuild.text.includes('【讨论室守则】'), '守则在系统提示词里，重建包不再带');
    assert.equal(daemon.agents.get(oldClaude)!.sends.length, sendsBefore, '旧会话没被发送');
    assert.ok(daemon.agents.get(oldClaude)!.archivedAt, '旧会话仍归档');

    act(svc, room, 'say', { text: '续接后问 Codex', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    assert.equal(room.state.participants[1].agentId, oldCodex, 'Codex 照常直接发送、唤回原会话');
    assert.equal(daemon.agents.get(oldCodex)!.archivedAt, null);

    // §9.7: the recorder keeps the same rule — a new session, and it gets the plain (self-contained) package.
    act(svc, room, 'summary_update', {});
    await drive(svc, room, () => room.state.summaries.length === 2 && idle(room));
    const recorder = room.state.recorder!;
    assert.notEqual(recorder.agentId, oldRecorder, '记录员新开会话');
    assert.equal(daemon.agents.get(recorder.agentId!)!.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.equal(eventsOf(room, 'dispatch_queued').filter(e => e.participant_id === 'recorder' && e.kind === 'rebuild').length, 0, '记录员不走重建');
    assert.ok(daemon.agents.get(oldRecorder)!.archivedAt, '旧记录员会话仍归档');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
