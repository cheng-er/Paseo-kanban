// T420 (r1 W1): 项目简报.md cannot be written — the room carries on. The question still goes out and is
// answered; the failure is said once as a notice, not every tick; nothing claims the brief was written;
// once the file can be written again a version is written with its brief_written and the notice goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, eventsOf, events, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { openStops } from '../shared/core/context.ts';
import { BRIEF_FILE } from '../shared/core/brief.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView } from '../shared/core/view.ts';

test('T420 a brief that cannot be written holds nothing: answers arrive, one notice, then the version lands', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const versions = room.state.briefs.length;
    const real = room.writeRecordFile.bind(room);
    let attempts = 0;
    let locked = true;
    room.writeRecordFile = (name: string, content: string) => {
      if (locked && name === BRIEF_FILE) { attempts++; throw new Error('EBUSY: resource busy or locked (simulated)'); }
      return real(name, content);
    };
    // The pin moves the brief's basis: every step from here wants a new version.
    act(svc, room, 'say', { to: 'all', text: '约束：只改 tools 目录 BRIEF-LOCK' });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room), 3000);
    act(svc, room, 'say', { to: 'all', text: '简报写不进去时这一问照常' });
    await drive(svc, room, () => idle(room), 3000);
    assert.ok(room.state.replies.some(r => r.seq > room.state.hostMessages.at(-1)!.seq), '提问照常发出并收到回答');
    assert.ok(attempts >= 1 && attempts <= 2, `不是每一拍都写：${attempts} 次`);
    const notices = room.state.stops.filter(x => x.reason === 'brief_failed');
    assert.equal(notices.length, 1, '提示只出现一次');
    assert.equal(notices[0].detail.blocking, false, '不阻塞');
    assert.match(notices[0].message, /项目简报写不进去：EBUSY/);
    assert.equal(room.state.briefs.length, versions, '没写成就不写 brief_written');
    const view = buildTalkView(room.state, svc.catalog.capabilities, () => 'idle', room.state.lastTs, 4000);
    assert.ok(view.banners.some(b => b.title === '项目简报没写进去' && b.tone === 'notice'), '房间里有一条不阻塞的提示');
    assert.equal(view.status.label, '等你发言', '房间状态不受影响');

    locked = false;
    await drive(svc, room, () => room.state.briefs.length > versions, 6000);
    const latest = room.state.briefs.at(-1)!;
    assert.ok(latest.pins.length >= 1, '补写的一版带上了新钉的约束');
    assert.equal(openStops(room.state).filter(x => x.reason === 'brief_failed').length, 0, '写成功后提示消失');
    assert.ok(eventsOf(room, 'stop_cleared').some(e => e.reason === 'brief_failed' && e.action === 'brief_written'));
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
