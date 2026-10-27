import test from 'node:test';
import assert from 'node:assert/strict';
import { dateStamp, expandDirTemplate, pathInside, previewRecordDir, templateRootAfterProject, uniqueDir } from '../shared/core/paths.ts';
import { conclusionExportDirFor, recordDirFor } from '../server/config.ts';

test('T64 dateStamp uses Asia/Shanghai and an invalid zone falls back without throwing', () => {
  assert.equal(dateStamp(new Date('2026-09-15T20:00:00-07:00'), 'Asia/Shanghai'), '20260916');
  assert.equal(dateStamp(new Date('2026-09-15T08:00:00-07:00'), 'Asia/Shanghai'), '20260915');
  const now = new Date('2026-09-15T20:00:00-07:00');
  assert.doesNotThrow(() => dateStamp(now, 'Not/A_Time_Zone'));
  assert.equal(dateStamp(now, 'Not/A_Time_Zone'), dateStamp(now));
});

test('T65 record and conclusion export directories use the same configured timezone date', () => {
  const now = new Date('2026-09-15T20:00:00-07:00');
  const record = recordDirFor('{data}\\records\\{date}-{short}', 'D:\\work\\p', 'room-test-zone', now, 'C:\\data', 'Asia/Shanghai');
  const conclusion = conclusionExportDirFor('{project}\\输出\\讨论室\\{date}-{short}', 'D:\\work\\p', 'room-test-zone', now, 'Asia/Shanghai');
  assert.equal(record, 'C:\\data\\records\\20260916-room-test-zone');
  assert.equal(conclusion, 'D:\\work\\p\\输出\\讨论室\\20260916-room-test-zone');
});

test('T39 pathInside: case, slash, and prefix-false', () => {
  assert.equal(pathInside('D:\\Work\\A', 'd:/work/a/sub'), true);
  assert.equal(pathInside('D:/work/ab', 'D:\\work\\ab\\x'), true);
  assert.equal(pathInside('D:\\work\\a', 'D:\\work\\ab'), false);
  assert.equal(pathInside('D:\\work\\a', 'D:\\work\\a'), true);
  assert.equal(pathInside('', 'D:\\work\\a'), false);
});

test('T39 uniqueDir suffixes -2 then -3; expandDirTemplate {data} and {project}', () => {
  const taken = new Set(['D:\\data\\records\\20260915-room-test-dup']);
  assert.equal(uniqueDir('D:\\data\\records\\20260915-room-test-dup', d => taken.has(d)), 'D:\\data\\records\\20260915-room-test-dup-2');
  taken.add('D:\\data\\records\\20260915-room-test-dup-2');
  assert.equal(uniqueDir('D:\\data\\records\\20260915-room-test-dup', d => taken.has(d)), 'D:\\data\\records\\20260915-room-test-dup-3');
  assert.equal(
    expandDirTemplate('{data}\\records\\{date}-{short}', { data: 'C:\\h\\discussion-room', date: '20260915', short: 'foo' }),
    'C:\\h\\discussion-room\\records\\20260915-foo',
  );
  assert.equal(
    expandDirTemplate('{project}\\输出\\讨论室\\{date}-{short}', { project: 'D:\\work\\p\\', date: '20260915', short: 'foo' }),
    'D:\\work\\p\\输出\\讨论室\\20260915-foo',
  );
  assert.equal(templateRootAfterProject('{project}\\输出\\讨论室\\{date}-{short}'), '输出\\讨论室');
  assert.equal(previewRecordDir('', '{data}\\records\\{date}-{short}', { data: 'C:\\h', date: dateStamp(new Date(2026, 8, 15)), short: '房间' }), 'C:\\h\\records\\20260915-房间');
});
