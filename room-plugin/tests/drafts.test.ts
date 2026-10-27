// T38 / R48 / R49: host drafts are files under {data}/drafts, never the room record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome, until } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { RoomRpc } from '../server/rpc.ts';
import { readJsonl, roomsDir, type Room } from '../server/store.ts';
import { clearDraft, draftPath, draftsDir, draftVersion, readDraft, writeDraft } from '../server/drafts.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { applyDraftAction, draftFormForAction, mergeNewRoomDraft, mergeRoomDraft, pruneNewRoomDraft, pruneRoomDraft, type RoomDraft } from '../shared/core/drafts.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const rid = () => `req-draft-${Date.now()}-${++n}`;
const SENTINEL = 'DRAFT-SENTINEL-T38-xyzzy-not-in-record';

function service(daemon: FakeDaemon, logs: string[] = []) {
  const catalog = loadCatalog(ROOT);
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  return new RoomService({ adapter: daemon, log: line => logs.push(line), catalog });
}

const spec = (project: string): CreateSpec => ({
  template: 'room', shortName: 'room-test-draft', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'codex', model: null, mode: 'auto' }],
});

const act = (svc: RoomService, room: Room, action: string, payload: Record<string, unknown> = {}) => svc.act(room, action, payload, rid(), null);
const idle = (room: Room) => !Object.values(room.state.dispatches).some(d => ['queued', 'accepted', 'waiting', 'unknown'].includes(d.phase));

test('T38 RPC write is atomic; success clears that form; failure keeps it; close clears the room; the record never sees the body', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = () => ({ reply: 'ok' });
  const logs: string[] = [];
  const svc = service(daemon, logs);
  const rpc = new RoomRpc(svc, () => 'connected');
  try {
    const room = svc.createRoom(spec(env.project));
    svc.start();
    act(svc, room, 'start', { text: '题目' });
    await until(() => idle(room) && room.state.replies.length === 2, 5000, 'answered');

    const put = rpc.draftPut({ name: room.id, data: { composer: { text: SENTINEL, to: ['p1'], mode: 'auto', quotes: [] }, forms: { finish: { note: SENTINEL }, raise: { note: SENTINEL, to: '40' } } } });
    assert.equal(put.ok, true);
    const file = draftPath(room.id);
    assert.equal(fs.existsSync(file), true);
    assert.deepEqual(fs.readdirSync(draftsDir()).filter(f => f.endsWith('.tmp')), []);
    assert.equal(readDraft(room.id)?.composer && (readDraft(room.id)!.composer as { text: string }).text, SENTINEL);

    // R94: each act carries the draft version this window saw; the server clears only on a match.
    const dv = () => draftVersion(room.id);
    const failedRaise = await rpc.act({ requestId: rid(), roomId: room.id, action: 'raise_limit', payload: { guard: 'ask_limit', to: 40, note: '' }, baseSeq: null, draftVersion: dv() });
    assert.equal(failedRaise.ok, false);
    assert.equal((readDraft(room.id)?.forms as { raise?: { note: string } })?.raise?.note, SENTINEL);

    const raised = await rpc.act({ requestId: rid(), roomId: room.id, action: 'raise_limit', payload: { guard: 'ask_limit', to: 40, note: '还要问' }, baseSeq: null, draftVersion: dv() });
    assert.equal(raised.ok, true);
    assert.equal((readDraft(room.id)?.forms as { raise?: unknown })?.raise, undefined);
    assert.equal((readDraft(room.id)?.forms as { finish?: { note: string } })?.finish?.note, SENTINEL);

    const said = await rpc.act({ requestId: rid(), roomId: room.id, action: 'say', payload: { to: ['p1'], text: '追问', mode: 'none' }, baseSeq: null, draftVersion: dv() });
    assert.equal(said.ok, true);
    await until(() => idle(room), 5000, 'said');
    assert.deepEqual(readDraft(room.id)?.composer, { to: ['p1'], mode: 'auto' });

    const finished = await rpc.act({ requestId: rid(), roomId: room.id, action: 'finish', payload: { note: '结语' }, baseSeq: null, draftVersion: dv() });
    assert.equal(finished.ok, true);
    await until(() => Boolean(room.state.closed), 5000, 'closed');
    assert.deepEqual(readDraft(room.id), {});

    const jsonl = fs.readFileSync(room.jsonlPath, 'utf8');
    const snapshot = fs.readFileSync(path.join(roomsDir(), `${room.id}.json`), 'utf8');
    const md = renderRoomMarkdown(readJsonl(room.jsonlPath).events);
    assert.equal(jsonl.includes(SENTINEL), false);
    assert.equal(snapshot.includes(SENTINEL), false);
    assert.equal(md.includes(SENTINEL), false);
    assert.ok(logs.every(line => !line.includes(SENTINEL)));
    assert.ok(logs.some(line => /draft write /.test(line) && line.includes(room.id) && /chars=\d+/.test(line)));
  } finally { await svc.stop(); env.cleanup(); }
});

test('T38 abandon clears the room drafts; emptying a form drops that key; new-room and screen files round-trip', () => {
  const env = tempHome();
  const logs: string[] = [];
  try {
    writeDraft('new-room', { shortName: 'room-test-d', text: SENTINEL }, line => logs.push(line));
    writeDraft('screen', { kind: 'new' }, line => logs.push(line));
    assert.equal((readDraft('new-room') as { text: string }).text, SENTINEL);
    assert.equal((readDraft('screen') as { kind: string }).kind, 'new');
    clearDraft('new-room', undefined, line => logs.push(line));
    assert.deepEqual(readDraft('new-room'), {});
    assert.throws(() => writeDraft('not-a-name', { text: 'x' }));
    assert.ok(logs.every(line => !line.includes(SENTINEL)));
  } finally { env.cleanup(); }
});

test('T38 a failed create keeps the new-room draft; a successful create clears it', async () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = new RoomRpc(svc, () => 'connected');
  try {
    rpc.draftPut({ name: 'new-room', data: { shortName: 'bad name!!', text: SENTINEL } });
    const failed = await rpc.create({ requestId: rid(), spec: { template: 'room', shortName: 'bad name!!', projectDir: env.project, participants: [{ provider: 'claude', model: null, mode: 'plan' }] } as never });
    assert.equal(failed.ok, false);
    assert.equal((readDraft('new-room') as { text: string }).text, SENTINEL);
    const ok = await rpc.create({ requestId: rid(), spec: spec(env.project) as never, draftVersion: draftVersion('new-room') });
    assert.equal(ok.ok, true);
    assert.deepEqual(readDraft('new-room'), {});
  } finally { void svc.stop(); env.cleanup(); }
});

test('T38 a successful task_start clears the composer, while unrelated forms remain', () => {
  const base = { composer: { text: '去改文件' }, forms: { finish: { note: '结语' } } };
  const next = applyDraftAction(base, 'task_start');
  assert.equal(next.composer?.text, undefined);
  assert.equal(next.forms?.finish?.note, '结语');
  assert.deepEqual(pruneRoomDraft({ composer: { text: '', to: ['p1'], mode: 'quote', quotes: [12] } }), {
    composer: { text: '', to: ['p1'], mode: 'quote', quotes: [12] },
  });
  assert.deepEqual(pruneNewRoomDraft({ picked: [] }), { picked: [] }, '主持人取消所有参与者后不应在 reload 后恢复默认选择');
  assert.deepEqual(mergeRoomDraft({ composer: { text: '旧文字', to: ['p1'] }, forms: { finish: { note: '旧结语' } } }, { composer: { text: '新文字' } }), {
    composer: { text: '新文字', to: ['p1'] }, forms: { finish: { note: '旧结语' } },
  });
  assert.deepEqual(mergeNewRoomDraft({ shortName: '旧名', text: '旧问题' }, { text: '新问题', picked: [] }), { shortName: '旧名', text: '新问题', picked: [] });
});

test('successful composer actions retain the room selections and clear only sent content', () => {
  const preferences: NonNullable<RoomDraft['composer']> = {
    to: ['p2'], mode: 'none',
    impl: {
      on: true, executor: { provider: 'codex', mode: 'auto', model: 'gpt-5', thinking: 'high' },
      newSession: true, verifier: 'p1', writerOn: true, writer: 'p2',
    },
  };
  const draft: RoomDraft = {
    composer: { ...preferences, text: '这次发出的消息', quotes: [12] },
    forms: { finish: { note: '尚未提交的结语' } },
  };
  for (const action of ['start', 'say', 'cc', 'task_start']) {
    assert.deepEqual(applyDraftAction(draft, action), {
      composer: preferences, forms: draft.forms,
    }, action);
  }
  assert.equal(draft.composer?.text, '这次发出的消息', 'cleanup does not mutate its input');
  assert.deepEqual(draft.composer?.quotes, [12]);
});

test('an attachment mode remains a saved choice even with no text or recipients', () => {
  for (const mode of ['auto', 'quote', 'none'] as const) {
    const expected = { composer: { mode } };
    assert.deepEqual(pruneRoomDraft(expected), expected);
    assert.deepEqual(applyDraftAction({ composer: { mode, text: '已发送', quotes: [3] } }, 'say'), expected);
    assert.deepEqual(mergeRoomDraft(expected, {}), expected, 'reload keeps the choice');
  }
});

test('W2/W3 empty forms are pruned for disk and each raised guard clears only its own draft', () => {
  assert.deepEqual(pruneRoomDraft({ forms: { focus: { text: '' }, summary: { text: '', note: '' } } }), {});
  const base = {
    forms: {
      raise_ask_limit: { guard: 'ask_limit', to: '40', note: '更多问题' },
      raise_token_budget: { guard: 'token_budget', to: '800000', note: '更多预算' },
      raise_context_swap_tokens: { guard: 'context_swap_tokens', to: '250000', note: '暂缓换新' },
      finish: { note: '结语' },
    },
  };
  assert.equal(draftFormForAction('raise_limit', { guard: 'ask_limit' }), 'raise_ask_limit');
  assert.equal(draftFormForAction('raise_limit', { guard: 'token_budget' }), 'raise_token_budget');
  assert.equal(draftFormForAction('raise_limit', { guard: 'context_swap_tokens' }), 'raise_context_swap_tokens');
  assert.equal(draftFormForAction('raise_limit'), 'raise', '旧版共用草稿仍可清理');
  const ask = applyDraftAction(base, 'raise_limit', { guard: 'ask_limit' });
  assert.equal(ask.forms?.raise_ask_limit, undefined);
  assert.equal(ask.forms?.raise_token_budget?.note, '更多预算');
  const tokens = applyDraftAction(base, 'raise_limit', { guard: 'token_budget' });
  assert.equal(tokens.forms?.raise_token_budget, undefined);
  assert.equal(tokens.forms?.raise_ask_limit?.note, '更多问题');
  const context = applyDraftAction(base, 'raise_limit', { guard: 'context_swap_tokens' });
  assert.equal(context.forms?.raise_context_swap_tokens, undefined);
  assert.equal(context.forms?.raise_token_budget?.note, '更多预算');
  assert.equal(tokens.forms?.finish?.note, '结语');
});

// --- 0.5 slice two: R84–R86 draft versions (T80–T86) ---

function draftRpc(svc: RoomService) { return new RoomRpc(svc, () => 'connected'); }
const ROOM_ID = '11111111-2222-4333-8444-555555555555';

test('T80 a put with the current version writes and bumps it', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    const empty = rpc.draftGet({ name: ROOM_ID });
    assert.equal(empty.ok, true);
    assert.equal(empty.data, null);
    assert.equal(empty.version, 0);
    const w1 = rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '一' } }, baseVersion: 0 });
    assert.equal(w1.ok, true);
    assert.equal(w1.version, 1);
    const w2 = rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '二' } }, baseVersion: 1 });
    assert.equal(w2.ok, true);
    assert.equal(w2.version, 2);
    const got = rpc.draftGet({ name: ROOM_ID });
    assert.equal((got.data as { composer: { text: string } }).composer.text, '二');
    assert.equal(got.version, 2);
    assert.equal('version' in (got.data as object), false, '草稿正文里不能有版本键');
  } finally { void svc.stop(); env.cleanup(); }
});

test('T81 a stale put is refused: nothing is written and the current version and data come back', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '一' } }, baseVersion: 0 });
    rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '二' } }, baseVersion: 1 });
    const stale = rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '旧窗口的字' } }, baseVersion: 1 });
    assert.equal(stale.ok, false);
    assert.equal(stale.conflict, true);
    assert.equal(stale.version, 2);
    assert.equal((stale.data as { composer: { text: string } }).composer.text, '二');
    assert.equal((readDraft(ROOM_ID) as { composer: { text: string } }).composer.text, '二', '磁盘内容不变');
    assert.equal(draftVersion(ROOM_ID), 2, '版本不变');
  } finally { void svc.stop(); env.cleanup(); }
});

test('T82 overwrite resolution: resending with the returned version succeeds and later saves go on', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    rpc.draftPut({ name: ROOM_ID, data: { text: '甲' } , baseVersion: 0 });
    rpc.draftPut({ name: ROOM_ID, data: { text: '乙窗口' } , baseVersion: 1 });
    const stale = rpc.draftPut({ name: ROOM_ID, data: { text: '甲窗口' }, baseVersion: 1 });
    assert.equal(stale.conflict, true);
    // 用我这份覆盖：按返回的当前版本重发。
    const over = rpc.draftPut({ name: ROOM_ID, data: { text: '甲窗口' }, baseVersion: stale.version });
    assert.equal(over.ok, true);
    assert.equal(over.version, 3);
    const again = rpc.draftPut({ name: ROOM_ID, data: { text: '甲窗口继续' }, baseVersion: 3 });
    assert.equal(again.ok, true, '覆盖之后保存不再冲突');
  } finally { void svc.stop(); env.cleanup(); }
});

test('T83 discard resolution: taking the server copy unblocks later saves', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    rpc.draftPut({ name: ROOM_ID, data: { text: '甲' } , baseVersion: 0 });
    rpc.draftPut({ name: ROOM_ID, data: { text: '乙窗口' } , baseVersion: 1 });
    const stale = rpc.draftPut({ name: ROOM_ID, data: { text: '甲窗口' }, baseVersion: 1 });
    assert.equal(stale.conflict, true);
    // 放弃我的改动：本地换成服务端那份，不写盘，baseVersion 取对方版本。
    const mine = stale.data;
    const baseVersion = stale.version;
    assert.equal((mine as { text: string }).text, '乙窗口');
    const next = rpc.draftPut({ name: ROOM_ID, data: { ...mine, extra: '继续写' }, baseVersion });
    assert.equal(next.ok, true, '放弃后保存不再冲突');
    assert.equal((readDraft(ROOM_ID) as { text: string }).text, '乙窗口');
  } finally { void svc.stop(); env.cleanup(); }
});

test('T84 the screen draft is never version-checked (R85)', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    rpc.draftPut({ name: 'screen', data: { kind: 'room', roomId: 'x' } });
    const late = rpc.draftPut({ name: 'screen', data: { kind: 'list' }, baseVersion: 99 });
    assert.equal(late.ok, true, '落后的 baseVersion 也照常写入');
    assert.equal(late.conflict, false);
    const missing = rpc.draftPut({ name: 'screen', data: { kind: 'new' } });
    assert.equal(missing.ok, true, '不传 baseVersion 也接受');
    assert.equal((readDraft('screen') as { kind: string }).kind, 'new');
  } finally { void svc.stop(); env.cleanup(); }
});

test('T85 a legacy draft file without a version record counts as 1; the body never carries a version key', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    writeDraft(ROOM_ID, { composer: { text: '旧文件' } }); // 0.4 及以前的写法：没有 .ver
    const got = rpc.draftGet({ name: ROOM_ID });
    assert.equal(got.version, 1, '无版本记录按 1');
    assert.equal('version' in (got.data as object), false);
    const w = rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '新' } }, baseVersion: 1 });
    assert.equal(w.ok, true);
    assert.equal(w.version, 2);
    const got2 = rpc.draftGet({ name: ROOM_ID });
    assert.equal((got2.data as { composer: { text: string } }).composer.text, '新');
    assert.equal(got2.version, 2);
    assert.equal('version' in (got2.data as object), false);
    assert.ok(!fs.existsSync(`${draftPath(ROOM_ID)}.ver`) || !readDraft(ROOM_ID)!.hasOwnProperty('version'));
  } finally { void svc.stop(); env.cleanup(); }
});

test('T86 clear is version-checked the same way (R84)', () => {
  const env = tempHome();
  const svc = service(new FakeDaemon());
  const rpc = draftRpc(svc);
  try {
    rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '一' } }, baseVersion: 0 });
    rpc.draftPut({ name: ROOM_ID, data: { composer: { text: '二' } }, baseVersion: 1 });
    const stale = rpc.draftClear({ name: ROOM_ID, baseVersion: 1 });
    assert.equal(stale.ok, false);
    assert.equal(stale.conflict, true);
    assert.equal((readDraft(ROOM_ID) as { composer: { text: string } }).composer.text, '二', '被拒的清不掉内容');
    const ok = rpc.draftClear({ name: ROOM_ID, form: 'composer', baseVersion: 2 });
    assert.equal(ok.ok, true);
    assert.equal(ok.version, 3);
    assert.deepEqual(readDraft(ROOM_ID), {});
  } finally { void svc.stop(); env.cleanup(); }
});
