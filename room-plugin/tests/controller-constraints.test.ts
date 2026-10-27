import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';

test('T504: each directory, capacity, tier and brief constraint gives a concrete refusal', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const input = { brief: f.brief, tier: '标准', workdir: f.copy, title: '测试' };
    for (const [patch, reason] of [
      [{ workdir: path.join(f.home, 'missing') }, /工作目录不存在/],
      [{ workdir: f.project }, /主工作区/],
      [{ workdir: room.recordDir }, /主工作区/],
      [{ tier: '不存在' }, /档位.*任务台设置/],
      [{ brief: path.join(f.home, 'missing.md') }, /任务单文件不存在/],
    ] as const) await assert.rejects(() => f.service.validateDispatch(room, { ...input, ...patch }), reason);
    room.append({ event: 'line_created', line_id: 'L1', n: 1, title: '占用', workdir: f.copy, tier: '标准' });
    room.append({ event: 'round_planned', line_id: 'L1', round: 1, role: 'implementation', config: room.state.controller!.rules.tiers[1], brief: f.brief, text: '任务', create_key: 'c1', message_id: 'm1', main_digest: null, new_session: true });
    await assert.rejects(() => f.service.validateDispatch(room, input), /目录.*重叠/);
    const child = path.join(f.copy, 'child'); fs.mkdirSync(child);
    await assert.rejects(() => f.service.validateDispatch(room, { ...input, workdir: child }), /目录.*重叠/);
    await assert.rejects(() => f.service.validateDispatch(room, { ...input, workdir: f.home }), /目录.*重叠/);
    const rules = structuredClone(room.state.controller!.rules); rules.policies.maxRunning = 1;
    await f.service.changeRules(room, rules, ['并行上限：1']);
    const other = path.join(f.home, 'other'); fs.mkdirSync(other);
    await assert.rejects(() => f.service.validateDispatch(room, { ...input, workdir: other }), /并行上限/);
  } finally { f.cleanup(); }
});

test('T504: junction aliases are canonicalized; a large brief is represented by its path', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), alias = path.join(f.home, 'main-alias');
    fs.symlinkSync(f.project, alias, 'junction');
    await assert.rejects(() => f.service.validateDispatch(room, { brief: f.brief, tier: '标准', workdir: alias, title: '测试' }), /主工作区/);
    const large = path.join(f.home, 'large.md'); fs.writeFileSync(large, '文'.repeat(80000));
    const result = await f.service.validateDispatch(room, { brief: large, tier: '标准', workdir: f.copy, title: '测试' });
    assert.equal(result.inline, false); assert.equal(result.brief, large);
  } finally { f.cleanup(); }
});
