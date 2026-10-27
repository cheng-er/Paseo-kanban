// 0.9 R239 (T352): the talker rules go into the system prompt of discussion sessions whose provider
// takes one (capability `systemPrompt`: Claude, Codex); their opening then carries no rules. After
// the CLI compacted itself the next package re-opens: room line and constraints for those, the full
// opening (rules included) for the others (Kimi through the fake daemon).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome, type Responder } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, ROOT, service, spec, taskResponder } from './helpers/task.ts';
import { loadCapabilities } from '../shared/core/templates.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { Room } from '../server/store.ts';

const lastSay = (room: Room, pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid && d.kind === 'say').at(-1)!;

test('T352 the capability table checks systemPrompt\'s type; Claude and Codex are marked, the ACP providers are not', () => {
  const source = fs.readFileSync(path.join(ROOT, 'data', 'capabilities.json'), 'utf8');
  const table = loadCapabilities(source);
  assert.equal(table.ok, true);
  if (!table.ok) return;
  assert.deepEqual(Object.fromEntries(Object.entries(table.table.providers).map(([id, p]) => [id, p.systemPrompt === true])), { claude: true, codex: true, kimi: false, grok: false });
  const bad = JSON.parse(source);
  bad.providers.claude.systemPrompt = 'yes';
  const refused = loadCapabilities(JSON.stringify(bad));
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /systemPrompt 应为布尔值/);
});

test('T352 Claude\'s session gets the rules as its system prompt, the recorder and the executor do not; the opening leaves them out; after a compaction Claude re-opens without rules, Kimi with them', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const base = taskResponder();
  let compactNext = new Set<string>();
  const responder: Responder = (agent, text, messageId) => {
    const r = base(agent, text, messageId);
    const used = /用量=(\d+)/.exec(text.split('【主持人】').at(-1) ?? text)?.[1];
    return {
      ...r,
      ...(compactNext.has(agent.provider) ? { compaction: { trigger: 'auto' as const, preTokens: 900000 } } : {}),
      ...(used ? { usage: { inputTokens: 1, outputTokens: 1, contextWindowUsedTokens: Number(used), contextWindowMaxTokens: 1000000 } } : {}),
    };
  };
  daemon.responder = responder;
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project, { participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'kimi', model: null, mode: 'plan' }] }));
    await open(svc, room, '开场 用量=40000');
    const [claude, kimi] = room.state.participants;
    const talker = svc.catalog.roles.talker.trim();
    assert.equal(daemon.agents.get(claude.agentId!)!.systemPrompt, talker, 'Claude 建会话收到守则作系统提示词');
    assert.equal(daemon.agents.get(kimi.agentId!)!.systemPrompt, null, 'Kimi（ACP）不传');
    const created = eventsOf(room, 'participant_created');
    assert.equal(typeof created.find(e => e.participant_id === 'p1')!.system_prompt?.version, 'string', '记版本');
    assert.equal(created.find(e => e.participant_id === 'p2')!.system_prompt, undefined);
    const firstClaude = Object.values(room.state.dispatches).find(d => d.participantId === 'p1' && d.kind === 'say')!;
    const firstKimi = Object.values(room.state.dispatches).find(d => d.participantId === 'p2' && d.kind === 'say')!;
    assert.ok(!firstClaude.text.includes('【讨论室守则】') && firstClaude.context?.intro?.rules === false, 'Claude 的开场信息不带守则');
    assert.ok(firstKimi.text.startsWith('【讨论室守则】') && firstKimi.context?.intro?.rules === true, 'Kimi 的开场信息带守则');

    // A constraint, given once to each.
    act(svc, room, 'say', { text: '只改 tools 目录。', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    for (const pid of ['p1', 'p2']) { act(svc, room, 'say', { text: '记住了吗？', to: [pid] }); await drive(svc, room, () => idle(room)); }

    // Claude's usage falls 45% and the range cannot be read whole: the usage-drop fallback.
    daemon.scanIncomplete = true;
    act(svc, room, 'say', { text: '继续 用量=22000', to: ['p1'] });
    await drive(svc, room, () => idle(room));
    daemon.scanIncomplete = false;
    assert.equal(eventsOf(room, 'context_compacted').at(-1)!.source, 'usage_drop');
    act(svc, room, 'say', { text: '下一问', to: ['p1'] });
    const reClaude = lastSay(room, 'p1');
    assert.ok(reClaude.context?.intro && reClaude.context.intro.rules === false, 'Claude 重给开场信息，不含守则');
    assert.ok(!reClaude.text.includes('【讨论室守则】'));
    assert.match(reClaude.text, /【讨论室 · room-test-task】你是参与者甲，房间里有 2 位参与者。/, '只重给房间信息');
    assert.match(reClaude.text, /【房间约束】[\s\S]*只改 tools 目录。/, '和约束');
    await drive(svc, room, () => idle(room));

    // Kimi compacts inside a turn (timeline): its next package re-opens with the rules.
    compactNext = new Set(['kimi']);
    act(svc, room, 'say', { text: '你也整理一下', to: ['p2'] });
    await drive(svc, room, () => idle(room));
    compactNext = new Set();
    act(svc, room, 'say', { text: '然后呢？', to: ['p2'] });
    const reKimi = lastSay(room, 'p2');
    assert.ok(reKimi.text.startsWith('【讨论室守则】') && reKimi.context?.intro?.rules === true, 'Kimi 重给含守则的完整开场信息');
    assert.match(reKimi.text, /【房间约束】[\s\S]*只改 tools 目录。/);
    await drive(svc, room, () => idle(room));

    // 0.10 (R402): a task executor gets its own requirements as its system prompt — not the talker rules.
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'claude', mode: 'acceptEdits' } });
    await drive(svc, room, () => Boolean(room.state.relays.at(-1)?.closed), 15000);
    const executor = room.state.executors.find(p => p.role === 'executor')!;
    const execPrompt = daemon.agents.get(executor.agentId!)!.systemPrompt;
    assert.ok(execPrompt?.includes('这个项目当前唯一的写者') && execPrompt !== talker, '执行方收到执行要求，不是守则');
    // 0.10 (R404): each summary's recorder session gets the recorder requirements as its system prompt.
    act(svc, room, 'summary_update', {});
    await drive(svc, room, () => Boolean(room.state.recorder?.agentId), 5000);
    const recPrompt = daemon.agents.get(room.state.recorder!.agentId!)!.systemPrompt;
    assert.ok(recPrompt?.includes('你是这个讨论室的记录员') && recPrompt !== talker, '记录员收到记录员要求，不是守则');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
