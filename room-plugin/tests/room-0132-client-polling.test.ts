import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { URL } from 'node:url';

/**
 * 0.13.2 C07: runs the production contribute() from index.client.tsx with a controlled clock.
 * Only the host surfaces, the RPC and time are replaced.
 */
function harness() {
  const require = createRequire(import.meta.url), ts = require('typescript');
  const source = fs.readFileSync(new URL('../index.client.tsx', import.meta.url), 'utf8');
  const exports: any = {};
  let nextId = 0, clock = 0, listener: ((e: unknown) => void) | null = null;
  const timers = new Map<number, { fn: () => void; due: number }>();
  const stats = { calls: 0, inFlight: 0, maxInFlight: 0 };
  let gate: Promise<void> | null = null;
  const client: any = {
    rpc: async (contract: { name: string }) => {
      assert.equal(contract.name, 'room.list');
      stats.calls++; stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      try { if (gate) await gate; return { entries: [], workspaces: [], sidebarPollMs: 60_000 }; }
      finally { stats.inFlight--; }
    },
    paseo: { workspaces: { list: async () => [] }, agents: { subscribe: (fn: (e: unknown) => void) => { listener = fn; return () => { listener = null; }; } } },
  };
  for (const name of ['SlashCommand', 'Surface', 'Screen', 'SettingsScreen', 'CommandCenterItem', 'SidebarItem', 'WorkspacePanel', 'TimelineRenderer', 'TimelineTransformer']) client['add' + name] = () => () => {};
  const imports: Record<string, unknown> = {
    './client/cache-scope.tsx': { withCacheScope: (c: unknown) => c },
    './shared/core/backend-connection.ts': { createHostProbe: () => ({ refresh: async () => {}, tick() {}, status: 'ok' }), connectionExplanation: () => null },
    './client/verified-room.ts': {}, './shared/version.ts': { CONTRACT_VERSION: 11 }, './shared/contracts.ts': { listRpc: { name: 'room.list' } },
    './shared/core/opening-display.ts': {}, './shared/core/notification-display.ts': {}, './client/panel-target.ts': {},
    'react-native': { Text: 'Text', View: 'View', Dimensions: { get:()=>({width:1440}),addEventListener:()=>({remove(){}}) } }, '@getpaseo/plugin/client/react-native': { Icon: 'Icon' }, zod: require('zod'),
    'react/jsx-runtime': { jsx: () => {}, jsxs: () => {} },
  };
  for (const name of ['attention-popover', 'app', 'controller-panel', 'room-card', 'controller-create', 'controller-settings', 'opening-card', 'notification-card', 'controller-takeover', 'controller-select']) imports['./client/' + name + '.tsx'] = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, {
    // The scheduler's Date.now() follows the same controlled clock as its timers.
    exports, Date: class extends Date { static now() { return 1_800_000_000_000 + clock; } }, console,
    require: (name: string) => { if (!(name in imports)) throw Error('Unexpected import ' + name); return imports[name]; },
    setTimeout: (fn: () => void, ms: number) => { const id = ++nextId; timers.set(id, { fn, due: clock + (ms ?? 0) }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    // The 1 s freshness interval only redraws buttons; it never calls the RPC.
    setInterval: () => -1, clearInterval() {},
  });
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      clock = next[1].due; timers.delete(next[0]); next[1].fn(); await flush();
    }
    clock = end; await flush();
  };
  return {
    stats, timers, flush, advance,
    start: () => exports.default(client) as () => void,
    emit: () => listener?.({ kind: 'upsert', agent: { id: 'a' } }),
    hold: () => { let release!: () => void; gate = new Promise<void>(r => { release = r; }); return () => { gate = null; release(); }; },
  };
}

test('0.13.2 C07 连续事件不增加轮询链；事件停止后回到每分钟一次的基线', async () => {
  const h = harness();
  const dispose = h.start(); await h.flush();
  assert.equal(h.stats.calls, 1);
  for (let i = 0; i < 100; i++) { h.emit(); await h.advance(500); assert.ok(h.timers.size <= 1, `at most one pending timer, saw ${h.timers.size}`); }
  assert.ok(h.stats.calls <= 101, `events coalesce: ${h.stats.calls}`);
  const before = h.stats.calls;
  await h.advance(60_000);
  assert.equal(h.stats.calls - before, 1, 'one call per idle minute once events stop');
  const steady = h.stats.calls;
  await h.advance(180_000);
  assert.equal(h.stats.calls - steady, 3);
  assert.equal(h.stats.maxInFlight, 1);
  dispose();
});

test('0.13.2 C07 定时与事件碰撞、在途期间的事件：同一时刻只有一个请求，事件只提前唤醒一次', async () => {
  const h = harness();
  const dispose = h.start(); await h.flush();
  // Event shortly before the timer is due: one request, not two.
  await h.advance(59_900); h.emit(); await h.advance(1_000);
  assert.equal(h.stats.calls, 2);
  assert.ok(h.timers.size <= 1);
  // Events while a request is in flight: no second request in parallel, one follow-up afterwards.
  const release = h.hold();
  await h.advance(60_000);
  assert.equal(h.stats.calls, 3); assert.equal(h.stats.inFlight, 1);
  for (let i = 0; i < 20; i++) { h.emit(); await h.advance(100); }
  assert.equal(h.stats.calls, 3, 'no request while one is in flight');
  release(); await h.flush();
  await h.advance(1_000);
  assert.equal(h.stats.calls, 4, 'one follow-up for the events seen in flight');
  assert.equal(h.stats.maxInFlight, 1);
  await h.advance(60_000);
  assert.equal(h.stats.calls, 5, 'back to the minute baseline');
  dispose();
});

test('0.13.2 C07 卸载：清掉调度；在途请求回来后不再安排下一次', async () => {
  const h = harness();
  const dispose = h.start(); await h.flush();
  h.emit();
  dispose();
  assert.equal(h.timers.size, 0, 'no timer left after dispose');
  await h.advance(120_000);
  assert.equal(h.stats.calls, 1);
  const h2 = harness();
  const release = h2.hold();
  const dispose2 = h2.start(); await h2.flush();
  assert.equal(h2.stats.inFlight, 1);
  dispose2(); release(); await h2.flush();
  assert.equal(h2.timers.size, 0);
  await h2.advance(120_000);
  assert.equal(h2.stats.calls, 1);
});
