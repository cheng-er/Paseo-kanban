// T142 (R108): when the executor commits its change, the verify package's project diff and the
// TaskView's file list both name the file — and carry the 「期间有新提交」 line (0.6.1 R95).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, events, eventsOf, open, service, spec, taskResponder } from './helpers/task.ts';
import { buildTalkView } from '../shared/core/view.ts';
import { validateEvents } from '../shared/core/validate.ts';

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

test('T142 executor commit lands in the verify package diff and the view, with the commit line', async () => {
  const env = tempHome();
  git(env.project, ['init']);
  git(env.project, ['config', 'user.email', 'room-test@example.invalid']);
  git(env.project, ['config', 'user.name', 'room-test']);
  fs.writeFileSync(path.join(env.project, 'base.txt'), 'base');
  git(env.project, ['add', '-A']);
  git(env.project, ['commit', '-m', 'base']);

  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({
    extra: (_a, text) => {
      if (!/派活 \d+ · 执行】/.test(text)) return null;
      fs.writeFileSync(path.join(env.project, 'relay-test.txt'), 'changed');
      git(env.project, ['add', '-A']);
      git(env.project, ['commit', '-m', 'the change']);
      return { reply: '<<<交付说明>>>\n改了 relay-test.txt 并提交\n<<<交付说明结束>>>' };
    },
  });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '改 relay-test.txt 并提交', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);
    assert.equal(relay.closed?.outcome, 'completed');

    const verifyDispatch = eventsOf(room, 'dispatch_queued').find(e => e.relay_step === 'verify')!;
    assert.match(verifyDispatch.text, /relay-test\.txt/, '验收包的项目差异含改动文件');
    assert.match(verifyDispatch.text, /期间有新提交/, '验收包带提交行');

    const view = buildTalkView(room.state, null, () => undefined, room.state.lastTs, 4000);
    const task = view.tasks[0];
    assert.ok(task.sections.files.changes.some(c => c.path === 'relay-test.txt'), 'TaskView 改动文件含 relay-test.txt');
    assert.match(task.sections.files.note ?? '', /期间有新提交/);
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
