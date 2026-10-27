// 0.7.1 (R138 / T179–T181): one Q4 rule for the default verifier — the first usable discussion
// participant on a different provider than the executor actually selected; same-provider as the
// fallback; an explicit host choice always wins; the writer is never excluded. The composer, the
// preview and task start all go through pickDefaultVerifier/defaultVerifier — no copies.
//
// The composer part is ported from acceptance/codex-0.7-20260917/composer-defaults.mjs: the same
// in-memory transpile of the real Composer, the same assertions; the new '../shared/core/relay.ts'
// import resolves to the real module — the rule itself is product code, not a test double.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, drive, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { defaultVerifier, pickDefaultVerifier } from '../shared/core/relay.ts';
import { applyDraftAction, type ComposerDraft } from '../shared/core/drafts.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript') as typeof import('typescript');

// ---------------------------------------------------------------- the pure rule (T181)

test('T181 pickDefaultVerifier: different-provider first, same-provider fallback, none → null; the writer is a candidate', () => {
  const candidates = [
    { id: 'p1', provider: 'claude', blocker: null },
    { id: 'p2', provider: 'codex', blocker: null },
    { id: 'p3', provider: 'codex', blocker: '正忙' },
  ];
  assert.equal(pickDefaultVerifier(candidates, 'codex'), 'p1', 'codex 执行方 → 第一个不同厂商 p1');
  assert.equal(pickDefaultVerifier(candidates, 'claude'), 'p2', 'claude 执行方 → 第一个不同厂商 p2');
  assert.equal(pickDefaultVerifier(candidates.filter(c => c.provider === 'codex'), 'codex'), 'p2', '没有不同厂商时同厂商兜底');
  assert.equal(pickDefaultVerifier([{ id: 'p3', provider: 'codex', blocker: '正忙' }], 'claude'), null, '全部不可用 → null');
  // R138: a candidate used as writer still counts — the caller does not subtract it.
  assert.equal(pickDefaultVerifier(candidates, 'codex'), 'p1', 'p1 即使先写说明也仍是默认验收方');
});

test('T181 task_start and previewTask pick the same default: writer=p1 + codex executor → verifier p1', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = service(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    const expected = defaultVerifier(room.state, 'codex');
    assert.equal(expected, 'p1', 'claude 参与者是 codex 执行方的默认验收方');

    // Actual dispatch (RPC path): the omitted verifier resolves to p1 — the writer is not excluded.
    // 0.10 (R403): this Q4 rule picks the verifier when the host chose a discussion participant.
    act(s, room, 'task_start', { text: 'room-test-071 spec then execute', writer: 'p1', executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant' });
    assert.equal(room.state.relays[0].verifier, 'p1', '实际派活：写说明的 p1 同时是默认验收方');

    // Preview path: same rule, nothing written — it must not throw on a valid dispatch shape.
    const preview = s.previewTask(room, { text: 'room-test-071 preview', executor: { provider: 'codex', model: null, mode: 'auto' }, new_session: false, writer: 'p1', verifier: null });
    assert.equal(preview[0]?.kind === 'say' ? preview[0].participantId : null, 'p1', '预览给出写说明的包');
    assert.equal(preview[1]?.kind, 'later');
    await drive(s, room, () => Boolean(room.state.relays[0].closed), 15000);
  } finally { await s.stop(); env.cleanup(); }
});

test('T181 defaultVerifier: blocked candidates skipped; no usable candidate → null (start refused)', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = service(daemon);
  try {
    const room = s.createRoom(spec(env.project));
    await open(s, room);
    // Remove every discussion participant: no candidate is usable at all.
    act(s, room, 'remove_participant', { participantId: 'p1' });
    act(s, room, 'remove_participant', { participantId: 'p2' });
    assert.equal(defaultVerifier(room.state, 'codex'), null);
    assert.throws(() => act(s, room, 'task_start', { text: 'room-test-071 no verifier', executor: { provider: 'codex', mode: 'auto' }, verifier_session: 'participant' }), /验收|参与者/);
  } finally { await s.stop(); env.cleanup(); }
});

// ---------------------------------------------------------------- the composer (T179/T180)

const find = (node: unknown, id: string): any => {
  if (!node || typeof node !== 'object') return null;
  const n = node as { props?: Record<string, unknown> & { testID?: string } };
  if (n.props?.testID === id) return n;
  for (const child of Array.isArray(node) ? node : Object.values(n.props ?? {})) { const found = find(child, id); if (found) return found; }
  return null;
};

async function composerEnv(success = true) {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder();
  const s = service(daemon);
  const room = s.createRoom(spec(env.project));
  await open(s, room);
  const view = buildTalkView(room.state, s.catalog.capabilities, () => 'idle', new Date().toISOString(), 4000);
  let composer: ComposerDraft = { text: 'room-test-071 task', impl: { on: true } };
  let last: { action: string; payload: Record<string, unknown> } | null = null;
  const refs: { current: unknown }[] = [];
  let refIndex = 0;
  let effects: (() => void)[] = [];
  const palette = new Proxy({ t: new Proxy({}, { get: () => '#111' }) }, { get: (o, k) => (o as Record<string, unknown>)[String(k)] ?? {} });
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const ui = new Proxy({ usePalette: () => palette, usePopover: () => ({ open() {} }) }, { get: (o, k) => (o as Record<string, unknown>)[String(k)] ?? String(k) });
  const roomContext = () => ({
    view, run: async (action: string, payload: Record<string, unknown>) => {
      last = { action, payload };
      if (success) composer = applyDraftAction({ composer }, action, payload).composer ?? {};
      return success;
    }, quotes: composer.quotes ?? [], clearQuotes() { composer = { ...composer, quotes: [] }; }, entry() {},
    who: (id: string) => view.participants.find(p => p.id === id), openSheet() {}, pending: null, narrow: false,
    composer, setComposer: (change: Partial<ComposerDraft>) => { composer = { ...composer, ...change }; },
  });
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useState: (v: unknown) => [v, () => {}],
      useEffect: (effect: () => void) => { effects.push(effect); },
      useRef: (v: unknown) => refs[refIndex++] ?? (refs[refIndex - 1] = { current: v }),
    },
    '@getpaseo/plugin/client/react-native': { Icon: 'Icon', TextInput: 'TextInput' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    './api.ts': { useCatalog: () => ({ data: { capabilities: s.catalog.capabilities } }), useModels: () => ({ data: null, isLoading: false }), usePreview: () => async () => ({ ok: true, packages: [] }) },
    // R213: the executor pick opens the shared sheet; tests switch it by writing the draft the sheet's 完成 writes.
    './cfg-sheet.tsx': { cfgLine: () => '', reuseFor: () => null, SessionConfigSheet: 'SessionConfigSheet' },
    './room.tsx': { useRoom: roomContext }, './timeline.tsx': { oneLine: (x: unknown) => x }, './ui.tsx': ui,
    // The composer computes the default through the product rule — real module, not a copy.
    '../shared/core/relay.ts': await import('../shared/core/relay.ts'),
    // 0.10 r1 (U3): the pick label 「Claude · 参与者甲」 comes from the shared view module.
    '../shared/core/view.ts': await import('../shared/core/view.ts'),
  };
  const js = ts.transpileModule(fs.readFileSync(path.join(ROOT, 'client/composer.tsx'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: Record<string, any> = {};
  vm.runInNewContext(js, { exports, require: (id: string) => { if (!(id in imports)) throw Error(`Unexpected import: ${id}`); return imports[id]; } });
  const render = () => {
    refIndex = 0; effects = [];
    const tree = exports.Composer({ banner: null, bannerCount: 0 });
    for (const effect of effects) effect();
    return tree;
  };
  const pickExecutor = (provider: string, mode: string) =>
    roomContext().setComposer({ impl: { ...(composer.impl ?? {}), executor: { provider, mode, model: null, thinking: null }, newSession: true } });
  return { env, s, room, view, composer: () => composer, render, pickExecutor, setComposer: roomContext().setComposer, last: () => last };
}

test('T179 switching the executor recomputes the default verifier (Codex → Claude and back)', async () => {
  const { env, s, room, render, pickExecutor } = await composerEnv();
  try {
    const initial = render();
    assert.equal(find(initial, 'impl-verifier').props.provider, 'claude', 'control: Codex executor defaults to the Claude participant');

    // R213: the sheet's 完成 writes executor {provider, mode, model, thinking} + newSession into the draft.
    pickExecutor('claude', 'acceptEdits');
    const updated = render();
    const executor = find(updated, 'impl-executor').props.provider;
    const verifier = find(updated, 'impl-verifier').props.provider;
    const expected = room.state.participants.find(p => p.participant_id === defaultVerifier(room.state, executor))?.provider;
    assert.equal(verifier, expected, 'changing the executor recomputes the default verifier');

    // And back: the same-provider default is a candidate, not a mistaken rule.
    pickExecutor('codex', 'auto');
    assert.equal(find(render(), 'impl-verifier').props.provider, 'claude', '切回 Codex 执行方，默认回到 Claude');
  } finally { await s.stop(); env.cleanup(); }
});

test('T180 an explicit verifier pick survives an executor switch; a stale pick falls back to the default', async () => {
  const { env, s, composer, render, pickExecutor } = await composerEnv();
  try {
    const initial = render();
    // The host picks the verifier by hand — same-provider on purpose.
    const cand = find(initial, 'impl-verifier').props.items.find((item: { id: string }) => item.id === 'cand-p2');
    assert.ok(cand, 'p2 在验收方候选里');
    cand.onPress();
    assert.equal((composer().impl as { verifier?: string }).verifier, 'p2');

    pickExecutor('claude', 'acceptEdits');
    const after = render();
    assert.equal(find(after, 'impl-verifier').props.provider, 'codex', '手选 p2 在执行方切换后保留（同厂商是合法手选）');

    // A stale explicit pick (id no longer a candidate) falls back to the recomputed default.
    composer().impl!.verifier = 'gone';
    const fallback = render();
    assert.equal(find(fallback, 'impl-verifier').props.provider, 'codex', '失效手选回到按当前执行方（claude）算的默认 p2');
  } finally { await s.stop(); env.cleanup(); }
});

// 0.9 (R252, §10.5.1): 0.8's multi-select 发给 chips and 附带 segment are gone — the card shows the room's
// target (a pick sets it for everyone) and sends exactly the recipients it shows; 问问 X lasts one message.
test('R252 the composer sends the recipients it shows; 问问 X lasts one message; implementation dispatch retains its configuration', async () => {
  const { env, s, composer, render, setComposer, last } = await composerEnv();
  try {
    setComposer({ impl: { on: false } });
    const send = find(render(), 'composer-send');
    assert.equal(send.props.disabled, false);
    send.props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(last()!.action, 'say');
    assert.equal(JSON.stringify(last()!.payload.to), JSON.stringify(['p1', 'p2']), '显示「全部」就带上全部收件人');
    assert.equal(last()!.payload.mode, 'auto');
    assert.equal(composer().text ?? '', '');
    setComposer({ text: '只问 Codex 一句', consult: 'p2' });
    assert.equal(find(render(), 'composer-say').props.children, '只这一条，下一条自动回到「全部」');
    find(render(), 'composer-send').props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(JSON.stringify({ to: last()!.payload.to, consult: last()!.payload.consult }), JSON.stringify({ to: ['p2'], consult: true }));
    assert.equal(composer().consult, undefined, '问问 X 只管这一条');
    const impl = { on: true, executor: { provider: 'codex', mode: 'auto', model: 'gpt-5', thinking: 'high' }, verifier: 'p1', writerOn: true, writer: 'p2' };
    setComposer({ text: '下一个任务', impl });
    const dispatch = find(render(), 'composer-dispatch');
    assert.equal(dispatch.props.disabled, false);
    dispatch.props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(composer().impl, impl);
    assert.equal(find(render(), 'composer-flow').props.value, 'impl');
  } finally { await s.stop(); env.cleanup(); }
});

// 0.9 (R252): quoting is decided by the quotes themselves — with quotes the message goes 只引用, without
// them it goes with the thread; a successful send consumes the quotes, a failed one keeps the draft.
test('R252 quotes decide 只引用: the send carries them, a success consumes them, a failed send keeps its draft', async () => {
  for (const success of [true, false]) {
    const { env, s, composer, render, setComposer, last } = await composerEnv(success);
    try {
      setComposer({ text: '引用后的问题', quotes: [12, 13], impl: { on: false } });
      const send = find(render(), 'composer-send');
      assert.equal(send.props.disabled, false);
      send.props.onPress();
      await new Promise(resolve => setImmediate(resolve));
      render();
      assert.equal(JSON.stringify({ mode: last()!.payload.mode, quotes: last()!.payload.quote_seqs }), JSON.stringify({ mode: 'quote', quotes: [12, 13] }));
      if (success) {
        assert.deepEqual(composer().quotes ?? [], []);
        setComposer({ text: '接着问' });
        find(render(), 'composer-send').props.onPress();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(last()!.payload.mode, 'auto', '没有引用时随对话线发出');
      } else {
        assert.equal(composer().text, '引用后的问题');
        assert.deepEqual(composer().quotes, [12, 13]);
      }
    } finally { await s.stop(); env.cleanup(); }
  }
});
