import {cachePartition} from '../shared/core/client-cache.ts';
// 0.6.1 rework, R94: an unresolved draft conflict blocks create; draft cleanup binds the
// submitted version (T104–T106). Ported from acceptance/codex-20260916/ui/draft-review.mjs —
// same in-memory transpile harness (UI primitives and React are test doubles; draft logic,
// submit, server checks and disk storage run the original code), assertions unchanged in spirit:
// the conflicted submit now must NOT create.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService, type CreateSpec } from '../server/engine.ts';
import { RoomRpc } from '../server/rpc.ts';
import * as serverDrafts from '../server/drafts.ts';
import * as coreDrafts from '../shared/core/drafts.ts';
import * as templates from '../shared/core/templates.ts';
import * as paths from '../shared/core/paths.ts';
import * as versions from '../shared/version.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript') as typeof import('typescript');
let n = 0;
const rid = () => `req-drafts-${Date.now()}-${++n}`;

const spec = (project: string): CreateSpec => ({
  template: 'room', shortName: 'room-test-drafts', projectDir: project,
  participants: [{ provider: 'claude', model: null, mode: 'plan' }, { provider: 'kimi', model: null, mode: 'default' }],
});

// ---------------------------------------------------------------- in-memory client harness

const flushMicrotasks = async () => { for (let i = 0; i < 20; ++i) await Promise.resolve(); };

function api() {
  return {
    get: async (name: string) => ({ data: serverDrafts.readDraft(name), version: serverDrafts.draftVersion(name) }),
    put: async (name: string, data: Record<string, unknown>, version?: number) => serverDrafts.putDraft(name, data, version),
    clear: async (name: string, form?: string, version?: number) => serverDrafts.clearDraftChecked(name, form, version),
  };
}

function transpile(rel: string, imports: Record<string, unknown>, timers?: { set: typeof setTimeout; clear: typeof clearTimeout }) {
  const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }, fileName: rel }).outputText;
  const exports: Record<string, unknown> = {};
  vm.runInNewContext(js, {
    exports, console, setTimeout: timers?.set ?? setTimeout, clearTimeout: timers?.clear ?? clearTimeout,
    require: (id: string) => {
      if (!(id in imports)) throw Error(`Unmocked import ${id} in ${rel}`);
      return imports[id];
    },
  }, { filename: path.join(ROOT, rel) });
  return exports as any;
}

function client(draftApi: ReturnType<typeof api>) {
  const pending = new Map<number, () => Promise<void>>();
  let timerId = 0;
  const timers = {
    set: ((fn: () => Promise<void>) => { const id = ++timerId; pending.set(id, fn); return id; }) as unknown as typeof setTimeout,
    clear: ((id: number) => pending.delete(id)) as unknown as typeof clearTimeout,
  };
  const react = {
    useState: (value: unknown) => [value, () => {}],
    useEffect: (callback: () => void) => callback(),
    useMemo: (callback: () => unknown) => callback(),
    useRef: (value: unknown) => ({ current: value }),
  };
  const partition=cachePartition({partitions:{}},'test-host','test-version');
  const drafts = transpile('client/drafts.ts', {
    './cache-scope.tsx':{useCachePartition:()=>partition,partitionFor:()=>partition},react, '../shared/core/drafts.ts': coreDrafts, './api.ts': { useDraftApi: () => draftApi },
  }, timers);
  return {
    drafts, react,
    async hydrateNew() { drafts.useNewRoomDraft(); await flushMicrotasks(); return drafts.useNewRoomDraft(); },
    async fireTimers() {
      const batch = [...pending.values()]; pending.clear();
      await Promise.all(batch.map(fn => fn())); await flushMicrotasks();
    },
    timersPending: () => pending.size,
  };
}

function find(node: any, predicate: (n: any) => boolean): any {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  const children = Array.isArray(node) ? node : Object.values(node.props ?? {});
  for (const child of children) { const got = find(child, predicate); if (got) return got; }
  return null;
}

function renderNewRoom(c: ReturnType<typeof client>, catalog: ReturnType<typeof loadCatalog>, create: unknown, act: unknown, onCreated: (id: string) => void) {
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const palette = new Proxy({ t: new Proxy({}, { get: () => '#111' }), narrow: false }, { get: (obj: any, key) => obj[key] ?? {} });
  const ui = new Proxy({ usePalette: () => palette, usePopover: () => ({ open() {} }) }, { get: (obj: any, key) => obj[key] ?? String(key) });
  const viewCatalog = {
    templates: { room: { ok: true, minParticipants: 2, maxParticipants: 6 } },
    capabilities: catalog.capabilities,
    defaults: { ...catalog.defaults, dataHome: path.join(process.env.PASEO_HOME!, 'discussion-room') },
  };
  const component = transpile('client/new-room.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, react: c.react,
    '@getpaseo/plugin/client': { usePaseo: () => ({}) },
    './rpc.ts': transpile('client/rpc.ts',{'@getpaseo/plugin/client':{useRpc:()=>act},react:{useCallback:(fn:unknown)=>fn},'../shared/version.ts':versions}),
    '@getpaseo/plugin/client/react-native': { ScrollView: 'ScrollView', Icon: 'Icon' },
    '@tanstack/react-query': { useQuery: () => ({ data: null }) },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '../shared/contracts.ts': { actRpc: {} },
    '../shared/core/templates.ts': templates,
    '../shared/core/paths.ts': paths,
    './api.ts': { useRetainedLegacyWrite:()=>({write:act}),useCreateRoom: () => create, useModels: () => ({ data: null, isLoading: false }), newRequestId: () => `ui-test-${Date.now()}-${++n}` },
    './cfg-sheet.tsx': { cfgLine: () => '', SessionConfigSheet: 'SessionConfigSheet' },
    './drafts.ts': c.drafts, './ui.tsx': ui,
  });
  return component.NewRoom({ catalog: viewCatalog, onCancel() {}, onCreated });
}

// ---------------------------------------------------------------- tests

test('T104 an unresolved conflict disables create, blocks submit and makes flush throw', async () => {
  const env = tempHome();
  try {
    const catalog = loadCatalog(ROOT);
    const daemon = new FakeDaemon();
    const svc = new RoomService({ adapter: daemon, log: () => {}, catalog });
    const rpc = new RoomRpc(svc, () => 'offline');
    const initial = { projectDir: env.project, shortName: 'room-test-ui', picked: ['claude:plan', 'codex:auto'], text: 'room-test-initial' };
    assert.equal(serverDrafts.putDraft('new-room', initial, 0).ok, true);
    const a = client(api());
    await a.hydrateNew(); // window A reads v1
    assert.equal(serverDrafts.putDraft('new-room', { ...initial, text: 'room-test-B-saved' }, 1).ok, true); // B saves v2
    a.drafts.useNewRoomDraft().set('text', 'room-test-A-submit');
    // flush() must throw while the conflict is unresolved — the submit path cannot proceed.
    await assert.rejects(() => a.drafts.useNewRoomDraft().flush(), /草稿和另一个窗口冲突，先选覆盖或放弃/);
    assert.equal(a.drafts.useNewRoomDraft().conflict?.version, 2);

    let created = 0;
    const tree = renderNewRoom(a, catalog,
      async (s: unknown, draftVersion?: number) => { created++; return rpc.create({ requestId: rid(), spec: s as never, draftVersion }); },
      (input: any) => rpc.act(input),
      () => {});
    assert.ok(find(tree, el => el.type === 'DraftConflictBanner'), 'the conflict banner is shown');
    const button = find(tree, el => el.props?.testID === 'create-room');
    assert.equal(button.props.disabled, true, '开始讨论 is disabled while the conflict stands');
    assert.equal(button.props.hint, '先处理草稿冲突');
    button.props.onPress();
    await flushMicrotasks();
    assert.equal(created, 0, 'a direct submit never reaches create');
    assert.equal(daemon.agents.size, 0, 'no sessions were created');
    await svc.stop();
  } finally { env.cleanup(); }
});

test('T105 create clears the new-room draft only for the version that was submitted', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = new RoomService({ adapter: daemon, log: () => {}, catalog: loadCatalog(ROOT) });
  try {
    const rpc = new RoomRpc(svc, () => 'offline');
    assert.equal(serverDrafts.putDraft('new-room', { text: 'room-test-kept' }, 0).ok, true);
    const stale = await rpc.create({ requestId: rid(), spec: spec(env.project) as never, draftVersion: 0 });
    assert.equal(stale.ok, true);
    assert.equal(serverDrafts.readDraft('new-room')?.text, 'room-test-kept', 'a stale version clears nothing');
    const matched = await rpc.create({ requestId: rid(), spec: spec(env.project) as never, draftVersion: 1 });
    assert.equal(matched.ok, true);
    assert.deepEqual(serverDrafts.readDraft('new-room'), {}, 'the matching version clears');
    assert.equal(serverDrafts.draftVersion('new-room'), 1, 'clearing does not bump the version');
    assert.equal(serverDrafts.putDraft('new-room', { text: 'room-test-kept-2' }, 1).ok, true);
    const missing = await rpc.create({ requestId: rid(), spec: spec(env.project) as never });
    assert.equal(missing.ok, true);
    assert.equal(serverDrafts.readDraft('new-room')?.text, 'room-test-kept-2', 'no version clears nothing');
  } finally { await svc.stop(); env.cleanup(); }
});

test('T106 act clears the room draft form only for the version that was submitted', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  const svc = new RoomService({ adapter: daemon, log: () => {}, catalog: loadCatalog(ROOT) });
  try {
    const rpc = new RoomRpc(svc, () => 'offline');
    const room = svc.createRoom(spec(env.project));
    assert.equal(serverDrafts.putDraft(room.id, { composer: { text: 'room-test-composer' } }, 0).ok, true);
    const stale = await rpc.act({ requestId: rid(), roomId: room.id, action: 'start', payload: { text: '只回复收到。' }, baseSeq: null, draftVersion: 0 });
    assert.equal(stale.ok, true, String(stale.error));
    assert.equal((serverDrafts.readDraft(room.id)?.composer as any)?.text, 'room-test-composer', 'a stale version keeps the composer draft');
    const matched = await rpc.act({ requestId: rid(), roomId: room.id, action: 'cc', payload: { text: '补充一条。', to: ['p1'] }, baseSeq: null, draftVersion: 1 });
    assert.equal(matched.ok, true, String(matched.error));
    assert.equal((serverDrafts.readDraft(room.id) as any)?.composer, undefined, 'the matching version clears the composer form');
  } finally { await svc.stop(); env.cleanup(); }
});

// ---------------------------------------------------------------- R97

test('room selections survive a successful send and a fresh client reload, without leaking to another room', async () => {
  const env = tempHome();
  const svc = new RoomService({ adapter: new FakeDaemon(), log: () => {}, catalog: loadCatalog(ROOT) });
  try {
    const rpc = new RoomRpc(svc, () => 'offline');
    const room = svc.createRoom(spec(env.project));
    const a = client(api());
    a.drafts.useRoomDraft(room.id);
    await flushMicrotasks();
    a.drafts.useRoomDraft(room.id).setComposer({ text: '开场问题', to: ['p2'], mode: 'none', quotes: [12] });
    await a.fireTimers();
    const started = await rpc.act({ requestId: rid(), roomId: room.id, action: 'start', payload: { text: '开场问题', to: ['p2'] }, baseSeq: null, draftVersion: a.drafts.useRoomDraft(room.id).draftVersion() });
    assert.equal(started.ok, true, String(started.error));
    const expected = { to: ['p2'], mode: 'none' };
    assert.deepEqual(serverDrafts.readDraft(room.id)?.composer, expected, 'the server retains settings before the client acknowledges success');
    a.drafts.useRoomDraft(room.id).afterAction('start');
    await flushMicrotasks();
    assert.deepEqual(a.drafts.useRoomDraft(room.id).composer, expected);
    const reloaded = client(api());
    reloaded.drafts.useRoomDraft(room.id);
    await flushMicrotasks();
    assert.deepEqual(reloaded.drafts.useRoomDraft(room.id).composer, expected);
    assert.equal(reloaded.drafts.useRoomDraft(room.id).conflict, null);
    const other = reloaded.drafts.useRoomDraft('11111111-2222-4333-8444-555555555556');
    assert.deepEqual(JSON.parse(JSON.stringify(other.composer)), {});
  } finally { await svc.stop(); env.cleanup(); }
});

// Codex draft script「覆盖在途时改回原文/改成新内容」: the overwrite RPC is held open,
// the host edits the field while it is in flight, and the newer local copy must reach
// disk — disk, the UI value and a reloaded window all agree afterwards.
async function overwriteInFlight(editValue: string) {
  const env = tempHome();
  try {
    const old = 'room-test-original-before-conflict';
    assert.equal(serverDrafts.putDraft('new-room', { text: old }, 0).ok, true);
    const baseApi = api();
    let hold = false;
    let release: () => void = () => {};
    const delayedApi = { ...baseApi, put: async (name: string, data: Record<string, unknown>, version?: number) => {
      const result = await baseApi.put(name, data, version);
      if (!hold) return result;
      return new Promise<typeof result>(resolve => { release = () => resolve(result); });
    } };
    const a = client(delayedApi);
    await a.hydrateNew();
    assert.equal(serverDrafts.putDraft('new-room', { text: 'room-test-B-newer' }, 1).ok, true);
    a.drafts.useNewRoomDraft().set('text', 'room-test-A-overwrite');
    await a.fireTimers();
    assert.ok(a.drafts.useNewRoomDraft().conflict, 'the save conflicted');
    hold = true;
    const overwriting = a.drafts.useNewRoomDraft().resolve('overwrite');
    await flushMicrotasks();
    assert.equal(serverDrafts.readDraft('new-room')?.text, 'room-test-A-overwrite');
    a.drafts.useNewRoomDraft().set('text', editValue); // the input is never disabled while resolving
    assert.ok(a.timersPending() > 0, 'an edit during the in-flight overwrite queues a save');
    hold = false; release(); await overwriting;
    await a.fireTimers();
    assert.equal(a.drafts.useNewRoomDraft().value.text, editValue);
    assert.equal(a.drafts.useNewRoomDraft().conflict, null);
    assert.equal(serverDrafts.readDraft('new-room')?.text, editValue, 'disk matches the UI value');
    const reloaded = client(api());
    assert.equal((await reloaded.hydrateNew()).value.text, editValue, 'a fresh window reloads it');
  } finally { env.cleanup(); }
}

test('T115 an edit during the in-flight overwrite that reverts to the original is still saved', async () => {
  await overwriteInFlight('room-test-original-before-conflict');
});

test('T116 an edit during the in-flight overwrite that changes the text is still saved', async () => {
  await overwriteInFlight('room-test-different-during-overwrite');
});

// ---------------------------------------------------------------- R98

test('T117 the version writes before the body: neither failure leaves a changed body at the old version', () => {
  const env = tempHome();
  try {
    const room = '11111111-2222-4333-8444-555555555555';
    serverDrafts.writeDraft(room, { composer: { text: 'room-test-base-v1' } });
    const versionFile = `${serverDrafts.draftPath(room)}.ver`;
    const body = () => (serverDrafts.readDraft(room)?.composer as any)?.text;
    // Occupy the .ver path (Codex's trick): the version write fails first, so the body
    // is never touched — the old code would have left a changed body at version 1.
    fs.mkdirSync(versionFile);
    assert.throws(() => serverDrafts.putDraft(room, { composer: { text: 'room-test-A-saved' } }, 1));
    fs.rmdirSync(versionFile);
    assert.equal(serverDrafts.draftVersion(room), 1, 'the version stayed');
    assert.equal(body(), 'room-test-base-v1', 'the body was never written');
    // A good write lands at version 2.
    assert.equal(serverDrafts.putDraft(room, { composer: { text: 'room-test-v2' } }, 1).ok, true);
    // The body is rejected by the deterministic size check, which now runs before the
    // version moves (R103): a refused write leaves both version and body untouched.
    const huge = 'x'.repeat(120_000);
    assert.throws(() => serverDrafts.putDraft(room, { composer: { text: huge } }, 2), /超过上限/);
    assert.equal(serverDrafts.draftVersion(room), 2, 'the version stayed');
    assert.equal(body(), 'room-test-v2', 'the body stayed');
    // A stale write is still refused afterwards.
    assert.equal(serverDrafts.putDraft(room, { text: 'room-test-stale' }, 1).ok, false);
    assert.equal(body(), 'room-test-v2');
  } finally { env.cleanup(); }
});

// ---------------------------------------------------------------- R102

// Codex draft-review-r2.mjs F1: render the new-room page, edit a field, let the debounced save
// land on disk WITHOUT re-rendering — the submit must send the current version, not the
// render-time snapshot, so the server clears the draft and logs no stale "未清" entry.
test('T123 create sends the draft version read at action time and the server clears it', async () => {
  const env = tempHome();
  const logs: string[] = [];
  const daemon = new FakeDaemon();
  const svc = new RoomService({ adapter: daemon, log: line => logs.push(line), catalog: loadCatalog(ROOT) });
  try {
    const catalog = loadCatalog(ROOT);
    const rpc = new RoomRpc(svc, () => 'offline');
    const initial = { projectDir: env.project, shortName: 'room-test-r102', picked: ['claude:plan', 'codex:auto'], text: 'room-test-v1' };
    assert.equal(serverDrafts.putDraft('new-room', initial, 0).ok, true);
    const a = client(api());
    await a.hydrateNew(); // render happens with v1 in memory

    let sentVersion: number | undefined;
    let created = 0;
    const tree = renderNewRoom(a, catalog,
      async (s: unknown, dv?: number) => { sentVersion = dv; created++; return rpc.create({ requestId: rid(), spec: s as never, draftVersion: dv }); },
      (input: any) => rpc.act(input),
      () => {});

    // Edit after the render and let the debounced save reach disk — the rendered tree is stale.
    a.drafts.useNewRoomDraft().set('text', 'room-test-v2-after-render');
    await a.fireTimers();
    assert.equal(serverDrafts.draftVersion('new-room'), 2, 'the debounced save advanced the disk version');

    const button = find(tree, el => el.props?.testID === 'create-room');
    assert.ok(button, '开始讨论 button rendered');
    button.props.onPress();
    await flushMicrotasks();
    await flushMicrotasks();

    assert.equal(created, 1, 'create ran');
    assert.equal(sentVersion, 2, 'create received the version read at action time, not the render snapshot');
    assert.deepEqual(serverDrafts.readDraft('new-room'), {}, 'the server cleared new-room');
    assert.equal(logs.filter(l => l.includes('未清')).length, 0, 'no stale "not cleared" log');
    await svc.stop();
  } finally { await svc.stop(); env.cleanup(); }
});

// ---------------------------------------------------------------- R103

// Codex oversize-draft.mjs: a deterministically refused draft (over the size cap) must not
// advance the version — the window that sent it keeps its baseVersion and can retry as-is.
test('T124 a refused oversized draft does not advance the version, and the same window saves again', () => {
  const env = tempHome();
  try {
    const room = '11111111-2222-4333-8444-555555555556';
    assert.deepEqual(serverDrafts.putDraft(room, { composer: { text: 'room-test-ok' } }, 0), { ok: true, version: 1 });
    assert.throws(() => serverDrafts.putDraft(room, { composer: { text: '甲'.repeat(120_000) } }, 1), /超过上限/);
    assert.equal(serverDrafts.draftVersion(room), 1, 'the refusal did not move the version');
    assert.equal((serverDrafts.readDraft(room)?.composer as any)?.text, 'room-test-ok', 'the body was not touched');
    assert.deepEqual(serverDrafts.putDraft(room, { composer: { text: 'room-test-shorter' } }, 1), { ok: true, version: 2 }, 'the same baseVersion still writes');
  } finally { env.cleanup(); }
});
