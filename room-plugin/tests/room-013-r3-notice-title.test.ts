import test from 'node:test';
import assert from 'node:assert/strict';
import {notificationEnvelope,readNotificationDisplay} from '../shared/core/notification-display.ts';

test('R3-1 rule-change notice title summarises instead of cutting mid-value', () => {
  const text='主持人改了规则表：派活规矩「回报长度」：200 字 → 201 字；派活规矩「没有动静阈值」：10 分钟 → 11 分钟';
  const shown=readNotificationDisplay(notificationEnvelope('e90523ef-a258-4b21-9ae7-eac8b599110e',[{kind:'system',text}],text));
  assert.equal(shown?.title,'主持人改了规则表 · 2 项');
  assert.match(shown!.summary,/11 分钟/);
});

test('R3-1 long single-line notice title ends with an ellipsis', () => {
  const text='派活「'+'很长的标题'.repeat(20)+'」待主持人同意（Opus）。';
  const shown=readNotificationDisplay(notificationEnvelope('e90523ef-a258-4b21-9ae7-eac8b599110e',[{kind:'system',text}],text));
  assert.equal(shown!.title.length,55);
  assert.ok(shown!.title.endsWith('…'));
});
