import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { cleanupTestPaths } from './helpers/fake.ts';

const UNIT_ROOT = path.join('D:', 'work', '_room-test', 'unit');
const fakeUrl = pathToFileURL(path.resolve(import.meta.dirname, 'helpers', 'fake.ts')).href;

/** Runs the real exit hook in a separate process that registers `foreign` and two directories it creates itself. */
function child(foreign: string, env: Record<string, string> = {}) {
  const code = `import fs from 'node:fs'; import path from 'node:path'; const { cleanupTestPaths } = await import(${JSON.stringify(fakeUrl)});
const own = fs.mkdtempSync(path.join(${JSON.stringify(UNIT_ROOT)}, 'cleanup-own-')); fs.writeFileSync(path.join(own, 'x.txt'), 'x');
const second = fs.mkdtempSync(path.join(${JSON.stringify(UNIT_ROOT)}, 'cleanup-own-'));
cleanupTestPaths(own, second, ${JSON.stringify(foreign)}, ${JSON.stringify(path.join(UNIT_ROOT, '..', 'outside-unit'))}); console.log(JSON.stringify([own, second]));`;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true, timeout: 120_000 });
  const [own, second] = JSON.parse(r.stdout.trim()) as string[];
  return { own, second, stderr: r.stderr, status: r.status, ms: Date.now() - started };
}

test('0.13.2 C10 退出清理只处理本进程创建的路径，跳过的路径会打印出来', async () => {
  fs.mkdirSync(UNIT_ROOT, { recursive: true });
  const foreign = fs.mkdtempSync(path.join(UNIT_ROOT, 'cleanup-foreign-'));
  try {
    await new Promise(r => setTimeout(r, 200));
    const r = child(foreign);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(r.own), false, '本进程创建的目录已删除');
    assert.equal(fs.existsSync(r.second), false, '多个路径一并清理');
    assert.doesNotMatch(r.stderr, /failed|timed out/);
    assert.ok(fs.existsSync(foreign), '别的进程先建的目录不动');
    assert.match(r.stderr, /skipped \(not created by this process\): .*cleanup-foreign-/);
  } finally { cleanupTestPaths(foreign); fs.rmSync(foreign, { recursive: true, force: true }); }
});

test('0.13.2 C10 清理时限用完就停下并打印剩下几条，不会卡住测试进程', async () => {
  fs.mkdirSync(UNIT_ROOT, { recursive: true });
  const foreign = fs.mkdtempSync(path.join(UNIT_ROOT, 'cleanup-foreign-'));
  try {
    await new Promise(r => setTimeout(r, 200));
    const r = child(foreign, { ROOM_TEST_CLEANUP_TIMEOUT_MS: '0' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /timed out after 0 ms; 2 path\(s\) left/);
    assert.ok(fs.existsSync(r.own) && fs.existsSync(r.second), '时限用完后不再删');
    assert.ok(r.ms < 20_000, `child exited after ${r.ms} ms`);
    for (const p of [r.own, r.second]) fs.rmSync(p, { recursive: true, force: true });
  } finally { cleanupTestPaths(foreign); fs.rmSync(foreign, { recursive: true, force: true }); }
});

test('10-11 测试临时目录直接删除，不再经过回收站', () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, 'helpers', 'fake.ts'), 'utf8');
  assert.doesNotMatch(source, /SendToRecycleBin|powershell/i);
});
