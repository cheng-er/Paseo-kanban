// 0.8 (R208 / T315): the command line's own parsing — the new repeatable --participant spec
// (provider:mode[:model[:thinking]]), config's expect-guarded payload where an unset flag keeps
// the current value, task --thinking on the executor spec, and finish/abandon --sessions.
// Each test exercises the exact functions room.mjs runs (tools/room-args.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error the CLI ships as plain .mjs — no type declarations for it
import { configArgs, executorSpec, participantSpec, sessionsArg } from '../tools/room-args.mjs';
import { loadCatalog } from '../server/config.ts';
import { ROOT } from './helpers/task.ts';

test('T315 new: --participant provider:mode[:model[:thinking]] parses model and strength', () => {
  assert.deepEqual(participantSpec('claude:plan'), { provider: 'claude', mode: 'plan', model: null, thinking: null });
  assert.deepEqual(participantSpec('claude:plan:fable-5.1'), { provider: 'claude', mode: 'plan', model: 'fable-5.1', thinking: null });
  assert.deepEqual(participantSpec('claude:plan:fable-5.1:high'), { provider: 'claude', mode: 'plan', model: 'fable-5.1', thinking: 'high' });
  assert.deepEqual(participantSpec('claude:plan::ultra'), { provider: 'claude', mode: 'plan', model: null, thinking: 'ultra' }, '空模型位 = 跟随默认');
  assert.throws(() => participantSpec('claude'), /provider:mode/);
  assert.throws(() => participantSpec('claude:plan:m:t:x'), /provider:mode/);
});

test('T315 config: unset flags keep the current value; expect guards the window; default resets', () => {
  const current = { model: 'fable-5.1', thinking: 'high', mode: 'plan' };
  const one = configArgs({ model: 'haiku-5' }, current);
  assert.deepEqual(one, { model: 'haiku-5', thinking: 'high', mode: 'plan', expect: current });
  const reset = configArgs({ thinking: 'default' }, current);
  assert.equal(reset.thinking, null, 'default = 回到跟随默认');
  assert.equal(reset.model, 'fable-5.1', '没给的字段保持当前值');
  assert.deepEqual(reset.expect, current);
  const cn = configArgs({ thinking: '跟随默认' }, current);
  assert.equal(cn.thinking, null);
  assert.throws(() => configArgs({ mode: 'default' }, current), /mode 没有「跟随默认」/);
  assert.throws(() => configArgs({}, current), /至少要给/);
  const mode = configArgs({ mode: 'acceptEdits' }, current);
  assert.equal(mode.mode, 'acceptEdits');
});

test('T315 task: --executor keeps provider[:model[:mode]] sniffing; --thinking lands on the spec', () => {
  const entries = loadCatalog(ROOT).capabilities!.entries;
  const bare = executorSpec('codex', entries, null);
  assert.deepEqual(bare, { provider: 'codex', model: null, mode: 'auto', thinking: null }, '无 mode 时取执行方默认');
  const sniffed = executorSpec('codex:full-access', entries, null);
  assert.deepEqual(sniffed, { provider: 'codex', model: null, mode: 'full-access', thinking: null }, '第二段是这家 mode 就当 mode');
  const model = executorSpec('codex:gpt-5.5', entries, null);
  assert.deepEqual(model, { provider: 'codex', model: 'gpt-5.5', mode: 'auto', thinking: null }, '不是 mode 就当模型，mode 回落默认');
  const full = executorSpec('codex:gpt-5.5:full-access', entries, 'xhigh');
  assert.deepEqual(full, { provider: 'codex', model: 'gpt-5.5', mode: 'full-access', thinking: 'xhigh' });
  assert.equal(executorSpec('claude:plan', entries, 'default').thinking, null, 'default = 跟随默认');
});

test('T315 finish/abandon: --sessions 只收 archive 或 keep', () => {
  assert.equal(sessionsArg('archive'), 'archive');
  assert.equal(sessionsArg('keep'), 'keep');
  assert.equal(sessionsArg(undefined), undefined, '不给就沿用记住的默认');
  assert.throws(() => sessionsArg('delete'), /archive 或 keep/);
});
