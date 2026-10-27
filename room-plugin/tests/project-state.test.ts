// 0.2 J: a project scan says when it is incomplete (R14), and an incomplete scan is
// never compared. Real directories, no daemon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureProjectState, completenessNote, describeCodeState, setMaxFilesForTests } from '../server/project-state.ts';
import { diffCodeStates, diffLines, NOT_COMPARABLE } from '../shared/core/codestate.ts';
import { foldEvents } from '../shared/core/state.ts';
import { buildLegacyView } from '../shared/core/view.ts';
import type { CodeState, RoomEvent } from '../shared/core/record.ts';
import { cleanupTestPaths } from './helpers/fake.ts';

function tempProject(files: number): { dir: string; cleanup: () => void } {
  const root = 'D:\\work\\_room-test\\unit';
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'scan-'));
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `内容 ${i}\n`);
  return { dir, cleanup: () => cleanupTestPaths(dir) };
}

test('R14 a scan that hits the file limit is marked truncated and is not comparable', () => {
  const p = tempProject(8);
  setMaxFilesForTests(5);
  try {
    const state = captureProjectState(p.dir, []);
    assert.equal(state.kind, 'files');
    assert.equal(state.truncated, true);
    assert.ok((state.files?.length ?? 0) <= 5);
    assert.match(describeCodeState(state), /采集不完整（达到 5 个文件上限）/);

    const whole = { kind: 'files' as const, files: state.files, truncated: false, unreadable: 0 };
    const diff = diffCodeStates(whole, state);
    assert.equal(diff.comparable, false);
    assert.equal(diff.reason, 'truncated');
    assert.deepEqual(diff.changes, []);
    // The other order is refused too: either side being partial is enough.
    assert.equal(diffCodeStates(state, whole).reason, 'truncated');
  } finally {
    setMaxFilesForTests(0);
    p.cleanup();
  }
});

test('R14 a file the scan cannot read is counted, and the count travels with the state', () => {
  const p = tempProject(3);
  const locked = path.join(p.dir, 'f1.txt');
  const user = process.env.USERNAME ?? '';
  let denied = false;
  try {
    // The acceptance asks for a genuinely unreadable file; on Windows that is an ACL deny.
    try { execFileSync('icacls', [locked, '/deny', `${user}:(R)`], { stdio: 'pipe', windowsHide: true }); denied = true; } catch { denied = false; }
    try { fs.readFileSync(locked); denied = false; } catch { /* expected */ }
    assert.ok(denied, 'icacls 没能拒绝读取，测试前提不成立');

    const state = captureProjectState(p.dir, []);
    assert.equal(state.unreadable, 1);
    assert.equal(state.files?.find(f => f.path === 'f1.txt')?.sha256, 'unreadable');
    assert.match(describeCodeState(state), /1 个文件无法读取/);
    // Unreadable alone does not block the comparison; it is counted over both sides and reported.
    const clean = { kind: 'files' as const, files: state.files?.map(f => ({ ...f, sha256: f.sha256 === 'unreadable' ? 'unreadable' : f.sha256 })), truncated: false, unreadable: 0 };
    const diff = diffCodeStates(clean, state);
    assert.equal(diff.comparable, true);
    assert.equal(diff.unreadable, 1);
  } finally {
    if (denied) { try { execFileSync('icacls', [locked, '/remove:d', user], { stdio: 'pipe', windowsHide: true }); } catch { /* best effort */ } }
    p.cleanup();
  }
});

test('R14 a complete scan says nothing extra', () => {
  const p = tempProject(2);
  try {
    const state = captureProjectState(p.dir, []);
    assert.equal(state.truncated, false);
    assert.equal(state.unreadable, 0);
    assert.equal(completenessNote(state), '');
    assert.ok(!describeCodeState(state).includes('采集不完整'));
  } finally {
    p.cleanup();
  }
});

test('R14 an old implementation record says 「采集不完整，不能比较」 instead of claiming there is no difference', () => {
  // 0.2 checkpoint one: implementation rooms are read only, so the wording lives in core and on the old-room page.
  assert.deepEqual(NOT_COMPARABLE, { missing: '无法比较（缺少验收前或验收后的项目状态）', kind: '无法比较（两次采集的项目类型不同）', truncated: '采集不完整，不能比较', history: '无法比较（两次采集之间的提交历史对不上）' });
  const full: CodeState = { kind: 'files', head: null, files: [{ path: 'a.txt', sha256: 'x' }], truncated: false, unreadable: 1 } as CodeState;
  const cut: CodeState = { ...full, truncated: true, unreadable: 0 } as CodeState;
  assert.deepEqual(diffLines(diffCodeStates(full, cut)), ['采集不完整，不能比较', '1 个文件无法读取，没有参与比较。']);
  assert.deepEqual(diffLines(diffCodeStates(null, full)), ['无法比较（缺少验收前或验收后的项目状态）', '1 个文件无法读取，没有参与比较。']);
  assert.deepEqual(diffLines(diffCodeStates({ ...full, unreadable: 0 } as CodeState, { ...full, unreadable: 0 } as CodeState)), ['没有差异']);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dir = path.join(root, 'selftest', 'records');
  const file = fs.readdirSync(dir).map(f => path.join(dir, f)).find(f => fs.readFileSync(f, 'utf8').includes('"verify_after"'));
  assert.ok(file, 'a self-test implementation record with a verification');
  const events = fs.readFileSync(file!, 'utf8').trim().split('\n').map(l => JSON.parse(l) as RoomEvent);
  const lastAfter = [...events].reverse().find(e => e.event === 'code_state' && (e as Extract<RoomEvent, { event: 'code_state' }>).phase === 'verify_after') as Extract<RoomEvent, { event: 'code_state' }>;
  lastAfter.state = { ...lastAfter.state, truncated: true };
  const view = buildLegacyView(foldEvents(events), null, new Date().toISOString(), 4000);
  assert.ok(view.diff);
  assert.equal(view.diff!.lines[0], '采集不完整，不能比较');
  const client = fs.readFileSync(path.join(root, 'client', 'legacy.tsx'), 'utf8');
  assert.match(client, /view\.diff\.lines\.map/, '旧版只读页把这几行显示出来');
});

test('T42 capture excludes the conclusion export root', () => {
  const root = 'D:\\work\\_room-test\\unit';
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'export-scan-'));
  try {
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep\n');
    const exportRoot = path.join(dir, '输出', '讨论室');
    const other = path.join(exportRoot, '20260915-other');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, '结论.md'), 'from other room\n');
    const before = captureProjectState(dir, [exportRoot]);
    fs.writeFileSync(path.join(other, 'extra.md'), 'also exported\n');
    const after = captureProjectState(dir, [exportRoot]);
    assert.deepEqual(diffCodeStates(before, after).changes, []);
    assert.ok(!(before.files ?? []).some(f => f.path.includes('结论') || f.path.includes('输出')));
  } finally { cleanupTestPaths(dir); }
});
