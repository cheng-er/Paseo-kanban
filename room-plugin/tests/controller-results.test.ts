import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempHome } from './helpers/fake.ts';
import { checkControllerResult } from '../server/controller-result.ts';
import { gitStatusDigest } from '../server/controller.ts';

test('T505: facts independently cover success, failure and unverifiable outcomes without a task verdict', async () => {
  const f = tempHome(), startedAt = new Date(Date.now() - 2000).toISOString();
  try {
    const file = path.join(f.project, 'DELIVERY.md');
    fs.writeFileSync(file, '# 交付\n\n## 回报\n第一段。\n\n第二段。\n\n自检退出码: 0\n');
    const base = { workdir: f.project, mainDir: f.project, role: 'implementation' as const, startedAt, turnStatus: 'idle' as const, mainDigest: null, lastReply: '回复' };
    const good = await checkControllerResult(base);
    assert.deepEqual(good.checks.map(c => c.status), ['passed', 'passed', 'passed', 'unverified']);
    assert.equal(good.verdict, null); assert.equal(good.report, '第一段。\n\n第二段。');
    assert.equal((await checkControllerResult({ ...base, turnStatus: 'error' })).checks[0].status, 'failed');
    assert.equal((await checkControllerResult({ ...base, turnStatus: 'permission' })).checks[0].status, 'failed');
    assert.equal((await checkControllerResult({ ...base, turnStatus: 'unverified' })).checks[0].status, 'unverified');
    fs.utimesSync(file, new Date(0), new Date(0));
    assert.equal((await checkControllerResult(base)).checks[1].status, 'failed');
    fs.writeFileSync(file, '自检退出码: 1'); assert.equal((await checkControllerResult(base)).checks[2].status, 'failed');
    fs.writeFileSync(file, '自检退出码: 0 后面有字'); assert.equal((await checkControllerResult(base)).checks[2].status, 'failed');
    fs.renameSync(file, path.join(f.project, 'saved.md'));
    assert.deepEqual((await checkControllerResult(base)).checks.slice(1, 3).map(c => c.status), ['failed', 'unverified']);
    assert.equal((await checkControllerResult(base)).report, '回复');
  } finally { f.cleanup(); }
});

test('T505: review verdict is copied literally and main-workspace porcelain is compared', async () => {
  const f = tempHome();
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: f.project, windowsHide: true });
    const baseline = await gitStatusDigest(f.project), copy = path.join(f.home, 'copy'); fs.mkdirSync(copy);
    const input = { workdir: copy, mainDir: f.project, role: 'review' as const, startedAt: new Date(Date.now() - 2000).toISOString(), turnStatus: 'idle' as const, mainDigest: baseline, lastReply: '' };
    fs.writeFileSync(path.join(copy, 'REVIEW.md'), '结论: 不通过');
    const no = await checkControllerResult(input); assert.equal(no.verdict, '不通过'); assert.equal(no.checks[2].status, 'passed'); assert.equal(no.checks[3].status, 'passed');
    fs.writeFileSync(path.join(f.project, 'changed.txt'), 'changed'); assert.equal((await checkControllerResult(input)).checks[3].status, 'failed');
    fs.writeFileSync(path.join(copy, 'REVIEW.md'), '结论: 通过'); assert.equal((await checkControllerResult(input)).verdict, '通过');
    fs.writeFileSync(path.join(copy, 'REVIEW.md'), '结论: 看起来不错'); assert.equal((await checkControllerResult(input)).checks[2].status, 'failed');
  } finally { f.cleanup(); }
});
