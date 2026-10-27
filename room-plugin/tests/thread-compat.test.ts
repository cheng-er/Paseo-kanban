// 0.9 R230 (T350): records written by 0.7.0, 0.7.1 and 0.8.0 — produced here by those versions'
// own engines (tests/helpers/legacy-builds.ts) — load, fold, validate, re-render, build a view and
// summarize under 0.9, closed or open; and a room such a version left open continues under 0.9:
// each session gets the opening once, then only the host's words, and 问问另一家 works on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, type FakeDaemon } from './helpers/fake.ts';
import { legacyBuild, LEGACY_BUILDS, type LegacyVersion } from './helpers/legacy-builds.ts';
import { act, drive, events, idle, service } from './helpers/task.ts';
import { ATTACH_HEAD, FILL_HEAD } from '../shared/core/context.ts';
import type { RoomEvent } from '../shared/core/record.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { foldEvents } from '../shared/core/state.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { buildTalkView, summarizeRoom } from '../shared/core/view.ts';
import type { RoomService } from '../server/engine.ts';
import type { Room } from '../server/store.ts';

const Q1 = 'A 端要拿到 B 端的执行结果，走 SFTP 回传还是走中继推送？';
const Q2 = '那 SFTP 断线了怎么重传？';
const Q3 = '临时文件放哪？';

/** Everything 0.9 does with a record it did not write: fold, validate, re-render, view, list summary. */
function underCurrent(all: RoomEvent[], svc: RoomService | null): void {
  const state = foldEvents(all);
  assert.deepEqual(validateEvents(all), [], '校验无报错');
  assert.ok(renderRoomMarkdown(all).length > 10, '能再生');
  const view = buildTalkView(state, svc?.catalog.capabilities ?? null, () => 'idle', state.lastTs, 4000);
  assert.equal(view.target.id, state.target);
  for (const p of view.participants) assert.equal(typeof p.thread.lagRounds, 'number');
  summarizeRoom(state, null);
}

for (const version of Object.keys(LEGACY_BUILDS) as LegacyVersion[]) {
  test(`T350 ${version}: its records load under 0.9, and a room it left open continues`, async () => {
    const { task: old, FakeDaemon: OldFakeDaemon } = await legacyBuild(version);
    const env = tempHome();
    // One daemon for both versions: the old helpers are typed on it and it is structurally a RoomAdapter.
    const daemon = new OldFakeDaemon();
    daemon.responder = old.taskResponder();
    const legacy = old.service(daemon);
    let fresh: RoomService | undefined;
    try {
      // The old engine: a full room it closes, and a room it leaves open.
      const closed = legacy.createRoom(old.spec(env.project, { shortName: 'room-test-compat-a' }));
      await old.open(legacy, closed, Q1);
      old.act(legacy, closed, 'say', { to: ['p1'], text: Q2, mode: 'auto' });
      await old.drive(legacy, closed, () => old.idle(closed));
      old.act(legacy, closed, 'cc', { to: ['p2'], text: '给 Codex 的背景：B 端在 NAT 后面。' });
      old.act(legacy, closed, 'pin', { seq: closed.state.hostMessages.find(m => m.text === Q2)!.seq });
      old.act(legacy, closed, 'focus', { text: '先定回传方式' });
      old.act(legacy, closed, 'say', { to: 'all', text: '两位再各说一句。', mode: 'auto' });
      await old.drive(legacy, closed, () => old.idle(closed));
      old.act(legacy, closed, 'task_start', { text: '把 relay-test.txt 改成 b', executor: { provider: 'codex', mode: 'auto' } });
      await old.closedRelay(legacy, closed);
      old.act(legacy, closed, 'abandon');
      await old.drive(legacy, closed, () => Boolean(closed.state.closed));
      const open = legacy.createRoom(old.spec(env.project, { shortName: 'room-test-compat-b' }));
      await old.open(legacy, open, Q1);
      await legacy.stop();

      for (const room of [closed, open]) {
        const all = events(room);
        assert.equal((all[0] as { plugin_version?: string }).plugin_version, version, `记录确实由 ${version} 写出`);
        underCurrent(all, null);
      }

      // 0.9 loads both and continues the open one.
      fresh = service(daemon as unknown as FakeDaemon);
      fresh.store.loadAll(() => {});
      assert.ok(fresh.store.get(closed.id)!.state.closed, '关闭的房间照旧是关闭的');
      const room = fresh.store.get(open.id)!;
      assert.equal(room.state.target, 'all', '旧记录没有当前对象：全部');
      const sent = (pid: string) => Object.values(room.state.dispatches).filter(d => d.participantId === pid && d.kind === 'say').at(-1)!;

      act(fresh, room, 'set_target', { target: 'p1' });
      act(fresh, room, 'say', { text: Q2 });
      await drive(fresh, room, () => idle(room));
      const first = sent('p1').text;
      assert.ok(first.startsWith('【讨论室守则】'), `旧会话在 0.9 的第一包带开场信息：${first.slice(0, 40)}`);
      assert.ok(first.endsWith(`【主持人】${Q2}`));
      act(fresh, room, 'say', { text: Q3 });
      await drive(fresh, room, () => idle(room));
      assert.equal(sent('p1').text, Q3, '之后只发原话');

      act(fresh, room, 'say', { text: '漏洞在哪？', to: ['p2'], consult: true, fill: 'fill' });
      await drive(fresh, room, () => idle(room));
      const consult = sent('p2').text;
      assert.ok(consult.startsWith('【讨论室守则】') && consult.includes(FILL_HEAD), 'Codex 在 0.9 的第一包：开场信息加补齐');
      act(fresh, room, 'say', { text: '继续。' });
      await drive(fresh, room, () => idle(room));
      assert.ok(sent('p1').text.startsWith(ATTACH_HEAD) && sent('p1').text.endsWith('【主持人】继续。'), '请教的问答回到主线');

      act(fresh, room, 'abandon');
      await drive(fresh, room, () => Boolean(room.state.closed));
      underCurrent(events(room), fresh);
    } finally { await legacy.stop(); await fresh?.stop(); env.cleanup(); }
  });
}
