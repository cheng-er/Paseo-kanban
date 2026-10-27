// T168 (R134): an implement message whose dispatch never began — the crash landed between
// host_message(implement) and relay_started — shows 没有发出：派活没有开始，请重新派活;
// the next dispatch's message shows its normal roles line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView } from '../shared/core/view.ts';
import type { EventDraft } from '../shared/core/record.ts';
import type { RoomService } from '../server/engine.ts';
import type { TimelineItem } from '../shared/core/view.ts';

type HostItem = Extract<TimelineItem, { type: 'host' }>;
const implementItems = (room: Parameters<typeof drive>[1]): HostItem[] =>
  buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000).timeline
    .filter((i): i is HostItem => i.type === 'host' && i.kind === 'implement');

test('T168 (R134) crash between the implement message and relay_started: the message says 没有发出', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  let fresh: RoomService | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    // Crash after host_message(implement) landed but before relay_started.
    const append = room.append.bind(room);
    room.append = (d: EventDraft) => { if (d.event === 'relay_started') throw new Error('SIMULATED_CRASH'); return append(d); };
    assert.throws(() => act(svc, room, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } }), /SIMULATED_CRASH/);
    room.append = append;
    await svc.stop();

    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    const loaded = fresh.store.get(room.id)!;
    const items = implementItems(loaded);
    assert.equal(items.length, 1);
    assert.equal(items[0].implement?.relayId, null);
    assert.equal(items[0].implement?.meta, '没有发出：派活没有开始，请重新派活');

    // Dispatching again works: the new message links its relay and shows the roles line.
    act(fresh, loaded, 'task_start', { text: '改 relay-test.txt', executor: { provider: 'codex', mode: 'auto' } });
    const again = implementItems(loaded);
    assert.equal(again.length, 2);
    assert.equal(again[0].implement?.relayId, null, '旧消息仍是「没有发出」');
    assert.equal(again[1].implement?.relayId, 'r1');
    assert.match(again[1].implement?.meta ?? '', /交给 Codex（新会话） · .+ 验收/);
    await drive(fresh, loaded, () => Boolean(loaded.state.relays.at(-1)?.closed), 20000);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
