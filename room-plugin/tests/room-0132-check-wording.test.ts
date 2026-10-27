import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { tempHome, until } from './helpers/fake.ts';
import { checkControllerResult } from '../server/controller-result.ts';
import { gitStatusDigest } from '../server/controller.ts';
import { ControllerEngine } from '../server/controller-engine.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { validateEvents } from '../shared/core/validate.ts';

const NEW = '主工作区 Git 状态未变', OLD = '主工作区未改';

test('0.13.2 C03 第四项核对按实际含义命名，并说明不证明文件内容未改', async () => {
  const f = tempHome();
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: f.project, windowsHide: true });
    const copy = path.join(f.home, 'copy'); fs.mkdirSync(copy);
    fs.writeFileSync(path.join(copy, 'DELIVERY.md'), '自检退出码: 0');
    const input = { workdir: copy, mainDir: f.project, role: 'implementation' as const, startedAt: new Date(Date.now() - 2000).toISOString(), turnStatus: 'idle' as const, mainDigest: await gitStatusDigest(f.project), lastReply: '' };
    const passed = (await checkControllerResult(input)).checks[3];
    assert.equal(passed.name, NEW); assert.equal(passed.status, 'passed');
    assert.equal(passed.detail, 'Git 状态摘要相同（不证明文件内容未改）');
    assert.equal(passed.detail.match(/porcelain|摘要/g)?.length, 1, '说明只出现一次');
    const plain = tempHome();
    try {
      const na = (await checkControllerResult({ ...input, mainDir: plain.project, mainDigest: null })).checks[3];
      assert.equal(na.name, NEW);
    } finally { plain.cleanup(); }
  } finally { f.cleanup(); }
});

async function finished(f: Awaited<ReturnType<typeof controllerFixture>>, legacy: boolean) {
  const room = await f.service.create(f.spec);
  if (legacy) {
    // A 0.13.1 writer stored the old check name in the ledger.
    const append = room.append.bind(room);
    room.append = (d: any) => {if(d.event==='round_planned'){const {report_chars,...old}=d;return append(old);}return append(d.event === 'round_checked' ? { ...d, checks: d.checks.map((c: any) => c.name === NEW ? { ...c, name: OLD } : c) } : d);};
  }
  await f.service.dispatch(room, { title: 'wording', tier: '照做', brief: f.brief, workdir: f.copy });
  const { line, agentId } = await f.sent(room);
  const round = line.rounds[0], file = path.join(f.copy, 'DELIVERY.md');
  await until(()=>round.sent&&f.fake.agents.get(agentId)!.status==='idle');
  fs.writeFileSync(file, '## 回报\n完成。\n自检退出码: 0');
  const stamp = new Date(Date.parse(round.startedAt!) + 1000); fs.utimesSync(file, stamp, stamp);
  f.fake.agents.get(agentId)!.pending = []; f.fake.agents.get(agentId)!.status = 'idle';
  await new ControllerEngine(f.service).tick();
  assert.ok(round.checks, 'round checked through the engine');
  return { room, line, notice: room.state.controller!.notices.find(n => n.kind === 'result' && n.lineId === line.id)! };
}

test('0.13.2 C03 结果通知与 room.md 用新名称', async () => {
  const f = await controllerFixture();
  try {
    const { room, line, notice } = await finished(f, false);
    assert.equal(line.rounds[0].checks![3].name, NEW);
    assert.ok(notice.text.includes('核对：5 项通过（1 项不适用）'), notice.text);
    assert.ok(!notice.text.includes(OLD));
    const md = renderRoomMarkdown(room.events);
    assert.ok(md.includes(`- ${NEW}：`)); assert.ok(!md.includes(OLD));
  } finally { f.cleanup(); }
});

test('0.13.2 C03 旧记录里的「主工作区未改」照常回放，显示为新名称，账本不改写', async () => {
  const f = await controllerFixture();
  try {
    const { room, line, notice } = await finished(f, true);
    assert.equal(line.rounds[0].checks![3].name, OLD, '账本保留原字段值');
    assert.deepEqual(validateEvents(room.events), []);
    assert.ok(notice.text.includes('核对：3 项通过（1 项不适用）'), notice.text);
    assert.ok(!notice.text.includes(OLD));
    const md = renderRoomMarkdown(room.events);
    assert.ok(md.includes(`- ${NEW}：`)); assert.ok(!md.includes(OLD));
  } finally { f.cleanup(); }
});
