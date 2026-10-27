// T425 (r1 U2): 资料 · 项目简报 says the note, the version and the time once — the page header has them,
// the file's own header lines are left out of the body; 「这版改了什么」 is kept as one line. The file's
// time is the room's time zone, named, not UTC.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, idle, open, service, spec, taskResponder } from './helpers/task.ts';
import { BRIEF_NOTE, briefParts } from '../shared/core/brief.ts';
import { zonedStamp } from '../shared/core/paths.ts';
import { RoomRpc } from '../server/rpc.ts';
import type { TalkView } from '../shared/core/view.ts';

test('T425 the brief file names its time zone; the page shows version, time and note once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'say', { to: 'all', text: '约束：只改 tools 目录 BRIEF-PAGE' });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });
    await drive(svc, room, () => idle(room) && room.state.briefs.length >= 2);
    const brief = room.state.briefs.at(-1)!;
    const file = fs.readFileSync(brief.path, 'utf8');
    const zone = svc.catalog.defaults.timezone;
    assert.match(file, new RegExp(`^- 生成时间：\\d{4} 年 \\d{1,2} 月 \\d{1,2} 日 \\d{2}:\\d{2}（${zone.replace('/', '\\/')}，GMT[+-]\\d+(:\\d{2})?）$`, 'm'), '本地时间并写明时区');
    assert.doesNotMatch(file, /\d{2}:\d{2}:\d{2}Z/, '不再是 UTC 带 Z');

    const view = (await new RoomRpc(svc, () => 'test').get({ roomId: room.id })).view as unknown as TalkView;
    const b = view.brief!;
    assert.equal(b.version, brief.version);
    assert.ok(b.text!.startsWith('## 约束'), '正文从第一节开始');
    for (const head of ['版本：', '生成时间：', BRIEF_NOTE, '# 项目简报']) assert.ok(!b.text!.includes(head), `正文不再重复：${head}`);
    assert.ok(b.text!.includes('约束：只改 tools 目录 BRIEF-PAGE') && b.text!.includes('## 开场问题') && b.text!.includes('## 当前摘要'));
    assert.equal(b.change, '约束新增 1 条。', '这版改了什么，一行');

    assert.deepEqual(briefParts('## 约束\n\n1. x\n'), { change: null, body: '## 约束\n\n1. x' }, '没有文件头也能拆');
    assert.match(zonedStamp(new Date('2026-09-27T14:19:52Z'), 'Asia/Shanghai'), /^2026 年 9 月 27 日 22:19（Asia\/Shanghai，GMT\+8）$/);
  } finally { await svc.stop(); env.cleanup(); }
});
