// 0.9.1 T385 (R265): Android Back in the discussion room. client/back.ts runs as it is, with
// react-native's BackHandler replaced by a stand-in that behaves like Android's — listeners are asked
// last-registered first, and the first that returns true keeps the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript') as typeof import('typescript');

/** Hooks for one component: refs and effects kept by call order, effects re-run when their deps change. */
class Component {
  private slots: ({ current: unknown } | { deps: unknown[] | undefined; cleanup?: (() => void) | void } | undefined)[] = [];
  private i = 0;
  private pending: (() => void)[] = [];
  useRef = (v: unknown) => { const k = this.i++; if (!this.slots[k]) this.slots[k] = { current: v }; return this.slots[k]; };
  useEffect = (fn: () => (() => void) | void, deps?: unknown[]) => {
    const k = this.i++;
    const prev = this.slots[k] as { deps: unknown[] | undefined; cleanup?: (() => void) | void } | undefined;
    if (prev && deps && prev.deps && deps.every((d, j) => d === prev.deps![j])) return;
    this.pending.push(() => { prev?.cleanup?.(); this.slots[k] = { deps, cleanup: fn() }; });
  };
  render<T>(body: () => T): T { current = this; this.i = 0; const out = body(); this.pending.splice(0).forEach(f => f()); return out; }
  unmount() { for (const s of this.slots) (s as { cleanup?: () => void } | undefined)?.cleanup?.(); this.slots = []; }
}
let current: Component;

const listeners: (() => boolean)[] = [];
const platform = { OS: 'android' };
const BackHandler = {
  addEventListener: (_event: string, fn: () => boolean) => {
    listeners.push(fn);
    return { remove: () => { const k = listeners.lastIndexOf(fn); if (k >= 0) listeners.splice(k, 1); } };
  },
};
/** A hardware Back press: true when someone in the plugin kept it, false when it goes to the host. */
const press = () => { for (const fn of [...listeners].reverse()) if (fn()) return true; return false; };

const js = ts.transpileModule(fs.readFileSync(path.join(ROOT, 'client/back.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const back: Record<string, any> = {};
vm.runInNewContext(js, {
  exports: back,
  require: (id: string) => {
    if (id === 'react') return { createContext: (value: unknown) => ({value}), useContext: (ctx: {value: unknown}) => ctx.value, useRef: (v: unknown) => current.useRef(v), useEffect: (fn: () => (() => void) | void, deps?: unknown[]) => current.useEffect(fn, deps) };
    if (id === 'react-native') return { BackHandler, Platform: platform };
    throw new Error(`Unexpected import: ${id}`);
  },
});

/** The surface with its screen, as app.tsx wires it. */
function surface(kind: string) {
  const c = new Component();
  const s = { kind, api: null as null | { away(): void; touched(): void } };
  const draw = () => { s.api = c.render(() => back.useSurfaceBack(s.kind, () => { s.kind = 'list'; draw(); })); };
  draw();
  return { get kind() { return s.kind; }, set(kind: string) { s.kind = kind; draw(); }, api: () => s.api!, unmount: () => c.unmount() };
}
/** A menu, sheet or drawer that closes on Back while it is open. */
function panel(open: boolean) {
  const c = new Component();
  const p = { open, closes: 0 };
  const draw = () => c.render(() => back.useBackClose(p.open, () => { p.closes++; p.open = false; draw(); }));
  draw();
  return { get open() { return p.open; }, get closes() { return p.closes; }, redraw: draw, set(o: boolean) { p.open = o; draw(); }, unmount: () => c.unmount() };
}

test('T385 in a room with nothing open: Back goes to the room list and is kept; on the list it goes to the host', () => {
  const s = surface('room');
  assert.equal(press(), true, '房间页：消费');
  assert.equal(s.kind, 'list', '回到房间列表');
  assert.equal(press(), false, '列表页：交给宿主');
  assert.equal(s.kind, 'list');
  s.set('new');
  assert.equal(press(), true, '新建讨论页也回到列表');
  assert.equal(s.kind, 'list');
  s.unmount();
  assert.equal(listeners.length, 0);
});

test('T385 with a menu or sheet open: Back closes it first and stays in the room', () => {
  const s = surface('room');
  const menu = panel(true);
  assert.equal(press(), true);
  assert.equal(menu.closes, 1, '先关弹层');
  assert.equal(menu.open, false);
  assert.equal(s.kind, 'room', '还在房间里');
  assert.equal(press(), true, '弹层关了再按：回列表');
  assert.equal(s.kind, 'list');
  menu.unmount(); s.unmount();
  assert.equal(listeners.length, 0);
});

test('T385 a drawer redrawn with a new onClose stays behind a menu opened on top of it', () => {
  const s = surface('room');
  const drawer = panel(true);
  const menu = panel(true);
  drawer.redraw(); drawer.redraw();
  assert.equal(press(), true);
  assert.equal(menu.closes, 1, '上面的菜单先关');
  assert.equal(drawer.closes, 0);
  assert.equal(press(), true);
  assert.equal(drawer.closes, 1, '再关资料抽屉');
  assert.equal(s.kind, 'room');
  assert.equal(press(), true);
  assert.equal(s.kind, 'list');
  menu.unmount(); drawer.unmount(); s.unmount();
});

test('T385 after the plugin sent the host elsewhere (打开原生会话), Back is the host\'s until a touch comes back', () => {
  const s = surface('room');
  s.api().away();
  assert.equal(press(), false, '交给宿主（它那一页的返回）');
  assert.equal(s.kind, 'room', '房间页没被偷偷切走');
  s.api().touched();
  assert.equal(press(), true);
  assert.equal(s.kind, 'list');
  s.unmount();
});

test('T385 off Android nothing is registered', () => {
  platform.OS = 'web';
  try {
    const s = surface('room');
    const menu = panel(true);
    assert.equal(listeners.length, 0);
    assert.equal(press(), false);
    assert.equal(s.kind, 'room');
    menu.unmount(); s.unmount();
  } finally { platform.OS = 'android'; }
  assert.equal(back.backTo('room'), 'list');
  assert.equal(back.backTo('new'), 'list');
  assert.equal(back.backTo('list'), null);
});
