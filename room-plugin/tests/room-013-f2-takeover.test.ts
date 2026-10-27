import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import { clientModule, flushHooks } from './helpers/hook-runtime.ts';
import { strictButtons, strictScreens } from './helpers/strict-host.ts';

// Any property access or call returns the same chainable — enough for z.object/z.string().uuid().
function zodChain(): any {
  const chain: any = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : chain), apply: () => chain });
  return chain;
}

// Runs the real contribute() against a mock host: captures surfaces, slash commands,
// listRpc calls and the agents.subscribe handler.
function fakeHost() {
  const noop = () => () => {};
  const stub = () => null;
  const surfaces: string[] = [], opened: string[] = [];
  const buttons = strictButtons(), screens = strictScreens();
  let slash: any = null, agentHandler: ((u: any) => void) | null = null, listCalls = 0;
  const client: any = {
    paseo: { workspaces: { list: async () => [] }, agents: { subscribe: (h: any) => { agentHandler = h; return noop(); } } },
    rpc: async () => { listCalls++; return { entries: [], workspaces: [] }; },
    openSurface: (id: string) => opened.push(id),
    openSettings: noop,
    addSurface: (id: string, C: unknown) => { surfaces.push(id); return screens.addSurface(id, C); },
    addScreen: (spec: any) => { surfaces.push(spec.id); return screens.addScreen(spec); },
    addSlashCommand: (c: any) => { slash = c; return noop(); },
    addSidebarItem: () => noop(), addWorkspacePanel: () => noop(), addCommandCenterItem: () => noop(),
    addSettingsScreen: () => noop(), addTimelineRenderer: () => noop(), addTimelineTransformer: () => noop(),
    addHeaderButton: buttons.addHeaderButton, addComposerPill: buttons.addComposerPill,
  };
  const m = clientModule('index.client.tsx', {
    './client/cache-scope.tsx': { withCacheScope: (c: any) => c },
    './shared/core/backend-connection.ts': { createHostProbe: () => ({ refresh() {}, tick() {}, status: 'ok' }), connectionExplanation: () => null },
    './client/verified-room.ts': { controllerStateFor: () => null, connectionStateFor: () => null, roomAttentionFor: () => null },
    './shared/version.ts': { CONTRACT_VERSION: 1 },
    './client/app.tsx': { RoomsSurface: stub },
    './client/attention-popover.tsx': { AttentionPopover: stub },
    './client/controller-panel.tsx': { ControllerPanel: stub },
    './client/room-card.tsx': { RoomCard: stub },
    './client/opening-card.tsx': { OpeningCard: stub },
    './client/notification-card.tsx': { NotificationCard: stub },
    './shared/core/notification-display.ts': { readNotificationDisplay: () => null },
    './shared/core/opening-display.ts': { readOpeningDisplay: () => null },
    'zod': { z: zodChain() },
    './client/controller-create.tsx': { ControllerCreate: stub },
    './client/controller-takeover.tsx': { ControllerTakeover: stub },
    './client/controller-select.tsx': { ControllerSelect: stub },
    './client/controller-settings.tsx': { ControllerSettings: stub },
    './client/panel-target.ts': { requestPanelLine() {}, clearPanelLine() {} },
    'react': {},
    'react/jsx-runtime': { jsx: (t: any, p: any) => ({ type: t, props: p }), jsxs: (t: any, p: any) => ({ type: t, props: p }) },
    'react-native': { Text: 'Text', View: 'View', Dimensions: { get:()=>({width:1440}),addEventListener:()=>({remove(){}}) } },
    '@getpaseo/plugin/client/react-native': { Icon: 'Icon' },
    './shared/contracts.ts': { controllerEntriesRpc: {}, catalogRpc: {}, listRpc: {} },
  });
  return { client, m, surfaces, screens, opened, fireAgent: () => agentHandler?.({}), listCalls: () => listCalls, slash: () => slash };
}

test('F2-I5 takeover registers only the ASCII surface and slash opens it', async () => {
  const h = fakeHost();
  const cleanup = h.m.default(h.client);
  await flushHooks();
  assert.ok(h.surfaces.includes('room-takeover'), `surfaces: ${h.surfaces.join(',')}`);
  for (const id of h.surfaces) assert.match(id, /^[\x20-\x7e]+$/, `non-ASCII surface id: ${id}`);
  h.slash().onSubmit({ agent: { id: 'a1' }, workspace: { id: 'w1' }, openSurface: (id: string) => h.opened.push(id), paseo: h.client.paseo, rpc: h.client.rpc });
  assert.deepEqual(h.opened, ['room-takeover']);
  cleanup();
});

test('F2-I5 source no longer registers a non-ASCII takeover id', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../index.client.tsx', import.meta.url)), 'utf8');
  for (const m of source.matchAll(/addSurface\('([^']+)'/g)) assert.match(m[1], /^[\x20-\x7e]+$/, `non-ASCII surface id: ${m[1]}`);
  for (const m of source.matchAll(/addScreen\(client,'([^']+)'/g)) assert.match(m[1], /^[a-z][a-z0-9-]*$/, `screen id the host rejects: ${m[1]}`);
});

test('F4-I5 takeover and create pages register through addScreen with readable titles', async () => {
  const h = fakeHost();
  const cleanup = h.m.default(h.client);
  try {
  await flushHooks();
  const title = (id: string) => h.screens.screens.get(id)?.title;
  assert.equal(title('room-takeover'), '新建任务台', 'the page chrome must not show the raw id');
  assert.equal(title('room-create'), '新建任务台');
  assert.equal(title('rooms'), '任务台');
  for (const [id, screen] of h.screens.screens) assert.notEqual(screen.title, id, `${id} still titled by its id`);
  } finally { cleanup(); }
});

test('F4-I5 hosts without addScreen fall back to the legacy addSurface', async () => {
  const h = fakeHost();
  delete h.client.addScreen;
  const cleanup = h.m.default(h.client);
  await flushHooks();
  assert.ok(h.screens.screens.has('room-takeover'));
  assert.equal(h.screens.screens.get('room-takeover')?.title, 'room-takeover');
  cleanup();
});

test('F2-m2 agent events refresh the entry list promptly and coalesce', async () => {
  const h = fakeHost();
  const cleanup = h.m.default(h.client);
  await flushHooks();
  const baseline = h.listCalls();
  assert.ok(baseline >= 1, 'contribute() fetches entries once at mount');
  // A burst of agent_update events must produce exactly one extra list call,
  // long before the 60 s sidebar poll would fire.
  h.fireAgent(); h.fireAgent(); h.fireAgent();
  await new Promise(r => setTimeout(r, 900));
  assert.equal(h.listCalls(), baseline + 1, `agent events coalesce to one refresh, got ${h.listCalls() - baseline}`);
  cleanup();
});

test('F4-I5 takeover page without a conversation shows a padded hint that names /room', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../client/controller-takeover.tsx', import.meta.url)), 'utf8');
  const hint = source.slice(source.indexOf('function TakeoverHint'));
  assert.match(hint, /padding:24/);
  assert.match(hint, /输入 \/room/);
  assert.equal(source.includes('/讨论室'), false, 'the slash command is /room');
});
