// T78 (R81): Seg as a standard single-choice group — one tab stop per group, arrow keys cycle
// through the enabled options and wrap at the ends, space/enter confirm, disabled options are
// skipped. The pure key logic lives in client/seg-key.ts; the component only wires it to Pressable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { segKey, segTabStop } from '../client/seg-key.ts';

const OPTS = [{ value: 'a' }, { value: 'b' }, { value: 'c', disabled: true }, { value: 'd' }];

test('T78 one tab stop: the selected option, or the first enabled when none/that one is disabled', () => {
  assert.equal(segTabStop(OPTS, 'b'), 'b');
  assert.equal(segTabStop(OPTS, 'c'), 'a', 'selected option disabled → first enabled');
  assert.equal(segTabStop(OPTS, 'zzz' as never), 'a', 'no selected option → first enabled');
  assert.equal(segTabStop([{ value: 'x', disabled: true }], 'x'), null, 'all disabled → no stop');
});

test('T78 arrows move to the next/previous enabled option, wrap around, and skip disabled', () => {
  for (const key of ['ArrowRight', 'ArrowDown']) {
    assert.deepEqual(segKey(OPTS, 'a', key), { value: 'b', focus: true });
    assert.deepEqual(segKey(OPTS, 'b', key), { value: 'd', focus: true }, 'skips disabled c');
    assert.deepEqual(segKey(OPTS, 'd', key), { value: 'a', focus: true }, 'wraps at the end');
  }
  for (const key of ['ArrowLeft', 'ArrowUp']) {
    assert.deepEqual(segKey(OPTS, 'd', key), { value: 'b', focus: true }, 'skips disabled c');
    assert.deepEqual(segKey(OPTS, 'a', key), { value: 'd', focus: true }, 'wraps at the start');
  }
  assert.equal(segKey(OPTS, 'c', 'ArrowRight')!.value, 'a', 'a disabled source falls back to the first enabled');
  assert.equal(segKey([{ value: 'x', disabled: true }], 'x', 'ArrowRight'), null, 'all disabled → nothing to do');
});

test('T78 space and enter confirm the focused option; other keys do nothing', () => {
  for (const key of [' ', 'Enter']) {
    assert.deepEqual(segKey(OPTS, 'b', key), { value: 'b', focus: false });
  }
  assert.equal(segKey(OPTS, 'c', ' '), null, 'disabled option cannot be confirmed');
  for (const key of ['Tab', 'Escape', 'x', 'PageDown']) assert.equal(segKey(OPTS, 'b', key), null, `${key} is not Seg's`);
});
