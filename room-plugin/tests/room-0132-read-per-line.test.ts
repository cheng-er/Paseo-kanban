import test from 'node:test';
import assert from 'node:assert/strict';
import { panelHarness } from './helpers/panel-harness.ts';
import { cachePartition } from '../shared/core/client-cache.ts';
import { lineReadKey, lineReadSeq, markRead } from '../shared/core/read-watermark.ts';

const unread = (h: ReturnType<typeof panelHarness>, id: string) => !!h.find('View', props => props.testID === 'unread-' + id);

test('0.13.2 D01 两条线乱序变化：只点开 L1 时 L2 仍未读', () => {
  const h = panelHarness();
  try {
    const l1 = h.view.lines[0];
    h.view.lines.push({ ...structuredClone(l1), id: 'L2', n: 2, title: 'second' });
    const l2 = h.view.lines[1];
    // Out of order: L2 carries a higher seq than L1, and later a lower one.
    l2.lastChangedSeq = 15; l1.lastChangedSeq = 12; h.render();
    assert.ok(unread(h, 'L1')); assert.ok(unread(h, 'L2'));
    h.find('Pressable', props => props.accessibilityLabel?.startsWith('L1 task'))!.props.onPress(); h.render();
    assert.equal(unread(h, 'L1'), false, 'L1 已读');
    assert.ok(unread(h, 'L2'), 'L2 的 seq 比 L1 大也仍未读');
    l2.lastChangedSeq = 11; h.render();
    assert.ok(unread(h, 'L2'), 'L1 的已读序号不会顺带清掉 seq 更小的 L2');
    h.find('Pressable', props => props.accessibilityLabel?.startsWith('L2 second'))!.props.onPress(); h.render();
    assert.equal(unread(h, 'L2'), false);
    l1.lastChangedSeq = 20; h.render();
    assert.ok(unread(h, 'L1')); assert.equal(unread(h, 'L2'), false, '新变化只让对应的线未读');
  } finally { h.dispose(); }
});

test('0.13.2 D01 旧的整房间已读值作为每条线的下限，不会把已看过的变化重新标未读', () => {
  const p = cachePartition({ partitions: {} }, 'host', '0.13.2');
  p.readSeq.room = 10; // written by 0.13.1 and earlier
  assert.equal(lineReadSeq(p, 'room', 'L1'), 10);
  assert.equal(markRead(p, 'room', 'L1', 8), false);
  assert.equal(markRead(p, 'room', 'L1', 14), true);
  assert.equal(lineReadSeq(p, 'room', 'L1'), 14); assert.equal(lineReadSeq(p, 'room', 'L2'), 10);
  assert.equal(p.readSeq.room, 10, '旧值不改写');
  assert.equal(p.readSeq[lineReadKey('room', 'L1')], 14);
  assert.equal(lineReadSeq(p, 'other', 'L1'), 0, '别的房间不受影响');
  (p.readSeq as any).room = 'garbage';
  assert.equal(lineReadSeq(p, 'room', 'L2'), 0, '损坏的旧值安全忽略');
  assert.throws(() => markRead(p, 'room', 'L1', -1)); assert.throws(() => markRead(p, 'room', '', 1));
});
