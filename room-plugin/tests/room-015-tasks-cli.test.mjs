import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../commands/room-line.mjs';

const roomId = '11111111-2222-4333-8444-555555555555';
const parse = args => parseArgs([...args, '--room', roomId]);

const actions = [
  [['new', '服务端', '--step', '设计', '--step', '实施', '--note', '先确认'], { 'task-action': 'new', title: '服务端', steps: '["设计","实施"]', note: '先确认' }],
  [['steps', 'T5', '--step', 'A', '--step', 'B', '--note', '拆分'], { 'task-action': 'steps', task: 'T5', steps: '["A","B"]', note: '拆分' }],
  [['goto', 'T3.2', '--reason', '重新核对'], { 'task-action': 'goto', task: 'T3.2', reason: '重新核对' }],
  [['add', 'T3', '复验', '--after', 'T3.2'], { 'task-action': 'add', task: 'T3', title: '复验', after: 'T3.2' }],
  [['done', 'T3', '--skip-rest'], { 'task-action': 'done', task: 'T3', 'skip-rest': true }],
  [['drop', 'T3', '--reason', '需求取消'], { 'task-action': 'drop', task: 'T3', reason: '需求取消' }],
  [['ls'], { 'task-action': 'ls' }],
  [['show', 'T3'], { 'task-action': 'show', task: 'T3' }],
];
for (const [args, options] of actions) test(`T1510 CLI task ${args[0]} maps positional and repeated options`, () => {
  const result = parse(['task', ...args]);
  assert.equal(result.command, 'task'); assert.equal(result.line, null); assert.equal(result.roomId, roomId);
  assert.deepEqual(result.options, { room: roomId, ...options });
});

for (const args of [[], ['unknown'], ['new'], ['steps'], ['goto'], ['add'], ['add', 'T1'], ['done'], ['drop'], ['show']]) {
  test(`T1511 CLI task ${args.join(' ') || '(missing action)'} rejects incomplete syntax`, () => {
    assert.throws(() => parse(['task', ...args]), args[0] === 'unknown' ? /task.*new.*steps.*goto.*add.*done.*drop.*ls.*show/ : /正确写法：/);
  });
}

for (const command of ['dispatch', 'rework', 'review', 'restart']) test(`T1512 CLI ${command} accepts --task`, () => {
  const args = command === 'dispatch'
    ? [command, '--title', '实施', '--tier', '照做', '--brief', path.resolve('brief.md'), '--workdir', path.resolve('copy')]
    : [command, 'L1', '--brief', path.resolve('brief.md')];
  const result = parse([...args, '--task', 't1.2']);
  assert.equal(result.options.task, 't1.2'); assert.equal(result.command, command);
});

for (const command of ['stop', 'done', 'status']) test(`T1513 CLI ${command} rejects --task`, () => {
  assert.throws(() => parse([command, ...(command === 'status' ? [] : ['L1']), '--task', 'T1.1']));
});
for (const [flag, value] of [['--step', 'A'], ['--reason', '原因'], ['--after', 'T1.1'], ['--skip-rest']]) {
  test(`T1514 CLI rejects ${flag} outside task`, () => {
    assert.throws(() => parse(['dispatch', '--title', '实施', '--tier', '照做', '--brief', path.resolve('b'), '--workdir', path.resolve('w'), flag, ...(value ? [value] : [])]));
  });
}

for (const stage of ['T1', 'T0.1', 'T1.0', 'T1.2.3', 'invalid']) test(`T1542 CLI rejects invalid --task stage ${stage}`, () => {
  assert.throws(() => parse(['rework', 'L1', '--brief', path.resolve('b'), '--task', stage]), /--task.*阶段编号/);
});
for (const args of [['new', '标题'], ['steps', 'T1'], ['drop', 'T1'], ['ls', '--step', 'A'], ['goto', 'T1.1', '--skip-rest'], ['done', 'T1', '--reason', '原因'], ['add', 'T1', '新阶段', '--note', '说明']]) {
  test(`T1543 CLI task rejects missing or inapplicable options: ${args.join(' ')}`, () => {
    assert.throws(() => parse(['task', ...args]), /正确写法：/);
  });
}
