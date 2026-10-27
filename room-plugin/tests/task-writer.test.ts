// T127 (R108): a writer drafts the 任务说明 first; execution starts without asking the host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, service, spec, taskResponder } from './helpers/task.ts';
import { validateEvents } from '../shared/core/validate.ts';

test('T127 writer first: the package carries the dispatch message; the spec lands under 派活-1 and execution starts at once', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ spec: '## 目标\n写入约定字符串 TASK-MARK-42\n\n## 验收标准\n文件内容含 TASK-MARK-42' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    act(svc, room, 'task_start', { text: '实现 TASK-MARK-42 的写入', writer: 'p1', executor: { provider: 'codex', mode: 'auto' } });
    const relay = await closedRelay(svc, room);

    // The writer's own session received a package containing the dispatch message.
    const writer = daemon.agents.get(room.state.participants[0].agentId!)!;
    const specSend = writer.timeline.find(i => i.type === 'user_message' && i.text?.includes('写任务说明'));
    assert.ok(specSend, '写说明的包送到了写说明者会话');
    assert.match(specSend!.text!, /【派活】实现 TASK-MARK-42 的写入/);

    // The spec block was persisted as 派活-1\任务说明.md.
    const specFile = path.join(room.recordDir, '派活-1', '任务说明.md');
    assert.ok(fs.existsSync(specFile), '任务说明落盘');
    assert.match(fs.readFileSync(specFile, 'utf8'), /TASK-MARK-42/);

    // Execution started with no host gate: the execute package carries the spec in full.
    const execDispatch = eventsOf(room, 'dispatch_queued').find(e => e.relay_step === 'execute')!;
    assert.ok(execDispatch, '执行包已排队');
    assert.match(execDispatch.text, /TASK-MARK-42/, '执行包含任务说明全文');
    assert.match(execDispatch.text, /【任务说明】/);
    assert.ok(!events(room).some(e => e.event === 'gate_confirmed'), '写说明完成后没有过目环节');

    assert.equal(relay.closed?.outcome, 'completed');
    assert.deepEqual(validateEvents(events(room)), []);
  } finally { await svc.stop(); env.cleanup(); }
});
