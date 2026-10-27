import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readJsonl } from '../server/store.ts';
import { conclusionMarkdown } from '../shared/core/conclusion.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { foldEvents } from '../shared/core/state.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { RoomFixture } from './helpers/room-fixture.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function finish(fx: RoomFixture, version: number, requestId: string): void {
  fx.push({ event: 'finish_requested', note: `第 ${version} 次结语`, final_summary: false, request_id: requestId });
  fx.push({ event: 'artifact_written', kind: 'conclusion', version, artifacts: [{ path: 'D:\\work\\_room-test\\fx\\输出\\结论.md', sha256: `sha-${version}` }], sheet_version: null, missing_sections: [], source_seq: fx.lastSeq, request_id: requestId });
  fx.push({ event: 'conclusion_exported', path: 'D:\\work\\_room-test\\fx\\项目结论\\结论.md', sha256: `export-${version}`, replaced: version > 1, request_id: requestId });
  fx.push({ event: 'stage_entered', stage: 'finish', reason: '主持人结束房间', stage_run_id: `finish-${version}`, request_id: requestId });
  fx.push({ event: 'room_closed', outcome: 'finished', request_id: requestId });
}

test('T67/T69: 结束、续接、再讨论、再结束可离线回放，结论记结束次数与覆盖语义', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }] });
  finish(fx, 1, 'request-finish-one');
  const firstClose = fx.state.closed!;
  fx.push({ event: 'room_reopened', note: '补充边界情况', previous_outcome: 'finished', request_id: 'request-reopen-one' });
  assert.equal(fx.state.closed, null);
  assert.equal(fx.state.finish, null);
  assert.equal(fx.state.stage, 'talk');
  assert.deepEqual(fx.state.reopens.map(x => ({ closeSeq: x.closeSeq, reopenSeq: x.reopenSeq, note: x.note })), [{ closeSeq: firstClose.seq, reopenSeq: fx.lastSeq, note: '补充边界情况' }]);

  const batch = fx.ask(['p1'], '一句话');
  fx.freeze(batch.batchId);
  fx.answer(batch.batchId, { p1: '好' });
  finish(fx, 2, 'request-finish-two');

  assert.deepEqual(validateEvents(fx.events), []);
  const finalState = fx.state;
  assert.equal(finalState.closed?.outcome, 'finished');
  assert.equal(finalState.stage, 'finish');
  assert.equal(finalState.artifacts.filter(x => x.kind === 'conclusion').at(-1)?.version, 2);
  assert.equal(finalState.conclusionExport?.replaced, true);
  const md = conclusionMarkdown(finalState, { recordFiles: ['room.jsonl', 'room.md'] });
  assert.match(md, /本房间结束过 2 次；第 1 次续接于 .*（补充边界情况）/);
  assert.match(renderRoomMarkdown(fx.events), /结论 第 2 次结束 写入记录目录/);
});

test('T68: 放弃后续接回到讨论阶段，并出现一次性提醒与时间线事件', () => {
  const fx = new RoomFixture({ participants: [{ provider: 'claude', label: 'Claude' }] });
  fx.push({ event: 'room_closed', outcome: 'abandoned', request_id: 'request-abandon-one' });
  fx.push({ event: 'room_reopened', note: '', previous_outcome: 'abandoned', request_id: 'request-reopen-two' });
  fx.push({ event: 'stop', reason: 'reopened_abandoned', message: '上次是放弃结束的，中断过的回合不会恢复', detail: { blocking: false }, request_id: 'request-reopen-two' });
  const state = fx.state;
  const view = buildTalkView(state, null, () => undefined, state.lastTs, 20_000);

  assert.equal(state.closed, null);
  assert.equal(state.stage, 'talk');
  assert.equal(view.status.label, '等你发言');
  assert.equal(view.timeline.filter(x => x.type === 'event' && x.text === '房间已续接').length, 1);
  assert.equal(view.banners.filter(x => x.text === '上次是放弃结束的，中断过的回合不会恢复').length, 1);
  assert.deepEqual(validateEvents(fx.events), []);
});

test('T70: room_reopened 只能接在新版已关闭房间之后，前态必须匹配', () => {
  const open = new RoomFixture({ participants: [{ provider: 'claude' }] });
  open.push({ event: 'room_reopened', note: '', previous_outcome: 'finished', request_id: 'request-invalid-open' });
  assert.ok(validateEvents(open.events).some(x => x.message.includes('尚未结束')));

  const mismatch = new RoomFixture({ participants: [{ provider: 'claude' }] });
  mismatch.push({ event: 'room_closed', outcome: 'abandoned', request_id: 'request-abandon-two' });
  mismatch.push({ event: 'room_reopened', note: '', previous_outcome: 'finished', request_id: 'request-invalid-state' });
  assert.ok(validateEvents(mismatch.events).some(x => x.message.includes('previous_outcome')));
});

test('T66: a record produced by 0.3 keeps its recorded directory when loaded under the new timezone default', () => {
  const file = path.join(ROOT, 'verify', '0.3', 'cp1', 'live', 'cp2', 'r1-room.jsonl');
  const { events, errors } = readJsonl(file);
  assert.deepEqual(errors, []);
  const created = events[0];
  assert.equal(created.event, 'room_created');
  if (created.event !== 'room_created') throw new Error('fixture is not a room record');
  const state = foldEvents(events);
  assert.equal(state.recordDir, created.record_dir);
  assert.equal(state.pluginVersion, '0.4.0');
});
