// T406 (R406): 项目简报.md in the record directory — a new version whenever the constraints, the
// summary version or the opening question change; versions count up; the text matches the record,
// constraints verbatim; a deleted or edited file is written again on reload; a rebuild package
// records which version it follows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, events, eventsOf, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { sha256 } from '../server/store.ts';
import { BRIEF_FILE, BRIEF_NOTE } from '../shared/core/brief.ts';
import { validateEvents } from '../shared/core/validate.ts';
import type { FakeDaemon as Fake } from './helpers/fake.ts';
import type { Room } from '../server/store.ts';

const CONS1 = '约束：只改 tools 目录，BRIEF-1';
const CONS2 = '约束：别动 README，BRIEF-2';
const briefs = (room: Room) => eventsOf(room, 'brief_written');
const file = (room: Room) => path.join(room.recordDir, BRIEF_FILE);
const text = (room: Room) => fs.readFileSync(file(room), 'utf8');

function noToolsForRecorder(daemon: Fake) {
  const read = daemon.readReply.bind(daemon);
  daemon.readReply = async (agentId, messageId, since) => {
    const r = await read(agentId, messageId, since);
    return daemon.agents.get(agentId)!.title.includes('记录员') ? { ...r, toolCount: 0 } : r;
  };
}

test('T406 a version per change of constraints, summary or opening; the file matches the record', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  noToolsForRecorder(daemon);
  const svc = service(daemon);
  let fresh: ReturnType<typeof service> | undefined;
  try {
    const room = svc.createRoom(spec(env.project));
    for (let i = 0; i < 3; i++) await svc.tick();
    assert.equal(briefs(room).length, 0, '还没有开场问题：不写');

    await open(svc, room, '题目：回传走哪条路？OPENING');
    const v1 = briefs(room)[0];
    assert.equal(v1.version, 1);
    assert.equal(v1.sha256, sha256(fs.readFileSync(file(room))), 'sha256 是文件的');
    assert.equal(v1.opening_seq, room.state.hostMessages[0].seq);
    for (const part of [BRIEF_NOTE, '- 版本：第 1 版', '题目：回传走哪条路？OPENING', '（没有生效的约束）', '（还没有摘要）']) assert.ok(text(room).includes(part), `第一版有：${part}`);

    act(svc, room, 'say', { to: 'all', text: CONS1 });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room) && briefs(room).length === 2);
    assert.ok(text(room).includes(`1. ${CONS1}`), '约束逐字、编号');
    assert.match(text(room), /这版改了什么：约束新增 1 条/);

    act(svc, room, 'summary_update');
    await drive(svc, room, () => idle(room) && briefs(room).length === 3);
    assert.equal(briefs(room)[2].summary_revision, 1);
    assert.ok(text(room).includes(room.state.summaries[0].text.trim()), '摘要原样放进去');

    act(svc, room, 'say', { to: 'all', text: CONS2 });
    act(svc, room, 'replace_pin', { seq: room.state.hostMessages.at(-1)!.seq, pin_id: room.state.pins[0].id });
    await drive(svc, room, () => idle(room) && briefs(room).length === 4);
    assert.ok(text(room).includes(`1. ${CONS2}`) && !text(room).includes(CONS1), '替代后只剩新的');
    for (let i = 0; i < 5; i++) await svc.tick();
    assert.equal(briefs(room).length, 4, '没变化不写新版');
    assert.deepEqual(briefs(room).map(b => b.version), [1, 2, 3, 4], '版本递增');

    // A new session's first package (rebuild) follows the brief and says which version.
    act(svc, room, 'rebuild_participant', { participantId: 'p1' });
    act(svc, room, 'say', { to: ['p1'], text: '重建之后的一问' });
    await drive(svc, room, () => idle(room));
    const rebuild = eventsOf(room, 'dispatch_queued').filter(e => e.kind === 'rebuild').at(-1)!;
    assert.deepEqual(rebuild.context?.brief, { version: 4 }, '重建包记简报版本');
    assert.ok(rebuild.text.includes(`1. ${CONS2}`), '重建包里的约束与简报同样写法');
    await svc.stop();

    // Deleted: the reload writes it again as a new version.
    fs.rmSync(file(room));
    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    fresh.start();
    const loaded = fresh.store.get(room.id)!;
    await drive(fresh, loaded, () => briefs(loaded).length === 5);
    assert.ok(fs.existsSync(file(loaded)));
    assert.match(text(loaded), /这版改了什么：简报文件缺失或被改动过，按记录重新生成。/);
    await fresh.stop();

    // Edited by hand: likewise.
    fs.appendFileSync(file(loaded), '\n我手改了一句\n');
    fresh = service(daemon);
    fresh.store.loadAll(() => {});
    fresh.start();
    const again = fresh.store.get(room.id)!;
    await drive(fresh, again, () => briefs(again).length === 6);
    assert.ok(!text(again).includes('我手改了一句'), '手改的内容不保留');
    assert.equal(briefs(again).at(-1)!.sha256, sha256(fs.readFileSync(file(again))));
    assert.deepEqual(validateEvents(events(again)), []);
  } finally { await svc.stop(); await fresh?.stop(); env.cleanup(); }
});
