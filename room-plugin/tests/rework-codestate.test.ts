// 0.6.1 rework, R95: project diffs include what was committed between the two captures (T108–T112).
// Real git repositories under D:\work\_room-test, no daemon.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { captureProjectState } from '../server/project-state.ts';
import { diffCodeStates, diffLines } from '../shared/core/codestate.ts';
import { verifyDuringNotice } from '../shared/core/relay.ts';
import type { CodeState } from '../shared/core/record.ts';
import type { RelayState } from '../shared/core/state.ts';
import { cleanupTestPaths } from './helpers/fake.ts';

function gitRepo(): { dir: string; cleanup: () => void } {
  const root = 'D:\\work\\_room-test\\unit';
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'room-test-gitdiff-'));
  git(dir, ['init']);
  return { dir, cleanup: () => cleanupTestPaths(dir) };
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', '-c', 'user.email=room-test@local', '-c', 'user.name=room-test', ...args], { cwd, encoding: 'utf8', windowsHide: true });
}

const commitAll = (dir: string, message: string) => { git(dir, ['add', '-A']); git(dir, ['commit', '-m', message]); };
const write = (dir: string, name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);

test('T108 a commit between captures lands in the diff and in the during-verification notice', () => {
  const repo = gitRepo();
  try {
    write(repo.dir, 'target.txt', 'v1\n');
    commitAll(repo.dir, 'first');
    const before = captureProjectState(repo.dir, []);
    assert.equal(before.kind, 'git');
    assert.ok(before.head);
    write(repo.dir, 'target.txt', 'v2\n');
    commitAll(repo.dir, 'second');
    const after = captureProjectState(repo.dir, [], before.head);
    assert.equal(after.committed?.base, before.head);
    assert.deepEqual(after.committed?.changes, [{ path: 'target.txt', change: 'modified' }]);

    const diff = diffCodeStates(before, after);
    assert.equal(diff.comparable, true);
    assert.deepEqual(diff.changes, [{ path: 'target.txt', change: 'modified' }]);
    assert.ok(diffLines(diff).some(l => /期间有新提交：.{7} → .{7}/.test(l)), 'diffLines announces the commit');

    const relay = { rework: 0, codeStates: [
      { phase: 'verify_before', round: 1, state: before, seq: 1 },
      { phase: 'verify_after', round: 1, state: after, seq: 2 },
    ] } as RelayState;
    const notice = verifyDuringNotice(relay);
    assert.equal(notice.kind, 'changed');
    if (notice.kind === 'changed') assert.match(notice.text, /target\.txt/);
  } finally { repo.cleanup(); }
});

test('T109 committed and worktree changes merge with every path listed once', () => {
  const repo = gitRepo();
  try {
    for (const name of ['cmod.txt', 'cdel.txt', 'cboth.txt', 'wonly.txt']) write(repo.dir, name, 'base\n');
    commitAll(repo.dir, 'base');
    const before = captureProjectState(repo.dir, []);
    write(repo.dir, 'cmod.txt', 'committed\n');
    write(repo.dir, 'cadd.txt', 'committed\n');
    fs.rmSync(path.join(repo.dir, 'cdel.txt'));
    write(repo.dir, 'cboth.txt', 'committed\n');
    commitAll(repo.dir, 'middle');
    write(repo.dir, 'cboth.txt', 'worktree\n');
    write(repo.dir, 'wonly.txt', 'worktree\n');
    const after = captureProjectState(repo.dir, [], before.head);

    const diff = diffCodeStates(before, after);
    assert.equal(diff.comparable, true);
    const paths = diff.changes.map(c => c.path);
    for (const name of ['cmod.txt', 'cadd.txt', 'cdel.txt', 'cboth.txt', 'wonly.txt']) {
      assert.equal(paths.filter(p => p === name).length, 1, `${name} appears exactly once`);
    }
    assert.equal(diff.changes.find(c => c.path === 'cadd.txt')?.change, 'added');
    assert.equal(diff.changes.find(c => c.path === 'cdel.txt')?.change, 'removed');
  } finally { repo.cleanup(); }
});

test('T110 an unknown base head records the error and refuses the comparison', () => {
  const repo = gitRepo();
  try {
    write(repo.dir, 'a.txt', 'v1\n');
    commitAll(repo.dir, 'first');
    const before = captureProjectState(repo.dir, []);
    write(repo.dir, 'a.txt', 'v2\n');
    commitAll(repo.dir, 'second');
    const after = captureProjectState(repo.dir, [], '0'.repeat(40));
    assert.ok(after.committed?.error, 'the failed history walk is recorded');
    assert.equal(after.committed?.changes, null);
    const diff = diffCodeStates(before, after);
    assert.equal(diff.comparable, false);
    assert.equal(diff.reason, 'history');
    assert.deepEqual(diffLines(diff), ['无法比较（两次采集之间的提交历史对不上）']);
  } finally { repo.cleanup(); }
});

test('T111 an old record with different heads and no committed field is history-incomparable', () => {
  const git = (head: string): CodeState => ({ kind: 'git', head, porcelain: [], porcelain_sha256: 'x', diff_sha256: 'y', files: [], truncated: false, unreadable: 0 });
  const diff = diffCodeStates(git('a'.repeat(40)), git('b'.repeat(40)));
  assert.equal(diff.comparable, false);
  assert.equal(diff.reason, 'history');
  assert.ok(!diffLines(diff).includes('没有差异'));
});

test('T112 the first commit after an empty repository lists the added files', () => {
  const repo = gitRepo();
  try {
    const before = captureProjectState(repo.dir, []);
    assert.equal(before.kind, 'git');
    assert.equal(before.head, null);
    write(repo.dir, 'new.txt', 'hello\n');
    write(repo.dir, 'second.txt', 'hello\n');
    commitAll(repo.dir, 'first');
    const after = captureProjectState(repo.dir, [], before.head);
    assert.equal(after.committed?.base, null);
    const diff = diffCodeStates(before, after);
    assert.equal(diff.comparable, true);
    assert.deepEqual(diff.changes.map(c => `${c.change} ${c.path}`), ['added new.txt', 'added second.txt']);
  } finally { repo.cleanup(); }
});
