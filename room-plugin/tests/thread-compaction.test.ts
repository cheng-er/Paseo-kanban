// 0.9 §9.1 (T357): the CLI compacted its own history. Main signal: a completed `compaction` item on
// the participant's timeline — inside a room turn (Claude's shape) or in an autonomous turn between
// two room turns with usage rising afterwards (Codex, as measured). Fallback when the range could
// not be read whole: a 40% usage drop. Either way the next package re-opens, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';

/** `【压缩】` in the package → the turn compacts (preTokens 43128); `用量=N` → reported context usage N. */
const responder: Responder = (agent, text) => {
  const used = /用量=(\d+)/.exec(text)?.[1];
  return {
    reply: `${agent.title} 的回答`,
    ...(text.includes('【压缩】') ? { compaction: { trigger: 'manual' as const, preTokens: 43128 } } : {}),
    usage: used ? { inputTokens: 100, outputTokens: 20, contextWindowUsedTokens: Number(used), contextWindowMaxTokens: agent.provider === 'codex' ? 243200 : 1000000 } : { inputTokens: 100, outputTokens: 20 },
  };
};

const lastSay = (room: Room, pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid && d.kind === 'say').at(-1)!;

test('T357 ① a compaction inside a room turn: one context_compacted from the timeline, the next package re-opens once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = responder;
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场：用量=28738');
    act(svc, room, 'say', { text: '【压缩】整理一下再答 用量=25051', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    const compacted = eventsOf(room, 'context_compacted');
    assert.equal(compacted.length, 1);
    assert.deepEqual({ source: compacted[0].source, trigger: compacted[0].trigger, pre: compacted[0].pre_tokens, agent: compacted[0].agent_id }, { source: 'timeline', trigger: 'manual', pre: 43128, agent: room.state.participants[0].agentId });
    assert.equal(typeof compacted[0].timeline_seq, 'number');
    act(svc, room, 'say', { text: '接着说', to: ['p1'] });
    assert.ok(lastSay(room, 'p1').context?.intro, '压缩后下一包重带开场信息');
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '再接着说', to: ['p1'] });
    assert.equal(lastSay(room, 'p1').context?.intro, undefined, '只重给一次');
    assert.equal(lastSay(room, 'p1').text, '再接着说');
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'context_compacted').length, 1, '之后的读取不重复记');
    assert.ok(!eventsOf(room, 'context_compacted').some(e => e.participant_id === 'p2'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T357 ② an autonomous compaction between two room turns, usage rising afterwards: found on the next read, recorded once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = responder;
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场：用量=19005');
    act(svc, room, 'say', { text: '补一问 用量=27959', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    const codex = room.state.participants[1].agentId!;
    daemon.autonomousCompaction(codex, 14511);
    act(svc, room, 'say', { text: '压缩之后的第一问 用量=28821', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    const compacted = eventsOf(room, 'context_compacted');
    assert.equal(compacted.length, 1, '房间回合之外的压缩也被看到');
    assert.deepEqual({ who: compacted[0].participant_id, source: compacted[0].source, trigger: compacted[0].trigger, pre: compacted[0].pre_tokens }, { who: 'p2', source: 'timeline', trigger: 'manual', pre: undefined });
    assert.ok(daemon.readSince.includes(Object.values(room.state.dispatches).filter(d => d.participantId === 'p2' && d.kind === 'say').at(-2)!.messageId), '扫描从上一次房间派活的消息起');
    assert.ok(room.state.participants[1].contextUsedTokens! > 27959, '用量上涨，按用量判断会漏');
    act(svc, room, 'say', { text: '再问一句 用量=28876', to: ['p2'] });
    assert.ok(lastSay(room, 'p2').context?.intro, '下一包重带开场信息');
    await drive(svc, room, () => idle(room));
    act(svc, room, 'say', { text: '又一句', to: ['p2'] });
    assert.equal(lastSay(room, 'p2').context?.intro, undefined);
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'context_compacted').length, 1, '不重复');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});

test('T357 ③ the range cannot be read whole: a 45% usage drop is the fallback; a drop with the range read and no item is not a compaction', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = responder;
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room, '开场：用量=40000');
    // Read whole, no compaction item: a big drop alone says nothing.
    act(svc, room, 'say', { text: '一问 用量=20000', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'context_compacted').length, 0, '读得到时间线时不看用量');
    act(svc, room, 'say', { text: '二问 用量=40000', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    daemon.scanIncomplete = true;
    act(svc, room, 'say', { text: '三问 用量=22000', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    const compacted = eventsOf(room, 'context_compacted');
    assert.equal(compacted.length, 1);
    assert.deepEqual({ source: compacted[0].source, trigger: compacted[0].trigger }, { source: 'usage_drop', trigger: null });
    act(svc, room, 'say', { text: '四问 用量=23000', to: ['p1'] });
    assert.ok(lastSay(room, 'p1').context?.intro, '兜底同样让下一包重带开场信息');
    await drive(svc, room, () => idle(room));
    assert.equal(eventsOf(room, 'context_compacted').length, 1, '用量没再降，不再记');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
