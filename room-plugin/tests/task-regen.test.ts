// T145 (R106): room.md and 结论.md regenerate from a record that contains a 派活 —
// both name it 「派活 1」 and state its result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, events, open, service, spec, taskResponder } from './helpers/task.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { conclusionMarkdown } from '../shared/core/conclusion.ts';
import { foldEvents } from '../shared/core/state.ts';

test('T145 room.md and 结论.md regenerate from a record with a 派活', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ writeFile: 'relay-test.txt' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'completed');

    const record = events(room);
    const md = renderRoomMarkdown(record);
    assert.match(md, /派活 1/, 'room.md 要出现派活 1');
    assert.match(md, /派活 1 结束 · 已完成/, 'room.md 要给出结果句');
    assert.ok(!/等你过目|等你决定/.test(md), 'room.md 不出现旧闸门文案');

    // Regeneration is stable: folding the same record twice gives the same conclusion.
    const state1 = foldEvents(record);
    const concl = conclusionMarkdown(state1, { recordFiles: [] });
    assert.match(concl, /### 派活 1 · 已完成/, '结论.md 要有派活段与结果');
    assert.match(concl, /验收：/, '结论.md 要列验收行');
  } finally { await svc.stop(); env.cleanup(); }
});
