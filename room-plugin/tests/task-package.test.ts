// T128 (R108/Q2): the execute package carries the dispatch message, quoted entries in full,
// the task description, the constraints and the project directory — and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDaemon, tempHome } from './helpers/fake.ts';
import { act, closedRelay, drive, events, eventsOf, open, service, spec, taskResponder } from './helpers/task.ts';

test('T128 execute package contents: dispatch, quotes, spec, constraints, project dir — no other discussion', async () => {
  const env = tempHome();
  const daemon = new FakeDaemon();
  daemon.responder = taskResponder({ spec: '## 目标\n按引用里的方案改\n\n## 验收标准\n文件已改' });
  const svc = service(daemon);
  try {
    const room = svc.createRoom(spec(env.project));
    await open(svc, room);
    const quotedSeq = room.state.replies.find(r => r.participantId === 'p1')!.seq;
    const quotedText = room.state.replies.find(r => r.participantId === 'p1')!.text;
    // A discussion message that is deliberately not quoted must not leak into the package.
    act(svc, room, 'cc', { to: ['p1'], text: '这句绝不能进执行包-UNIQUE77' });
    // A pinned constraint is part of the package.
    act(svc, room, 'cc', { to: ['p1'], text: '约束：只能改 relay-test.txt-CONS88' });
    act(svc, room, 'pin', { seq: room.state.hostMessages.at(-1)!.seq });

    act(svc, room, 'task_start', {
      text: '按引用方案改 relay-test.txt-DISPATCH99',
      writer: 'p1', executor: { provider: 'codex', mode: 'auto' }, quote_seqs: [quotedSeq],
    });
    await closedRelay(svc, room);

    const execDispatch = eventsOf(room, 'dispatch_queued').find(e => e.relay_step === 'execute')!;
    const text = execDispatch.text;
    assert.match(text, /【派活】按引用方案改 relay-test\.txt-DISPATCH99/, '含派活消息');
    assert.ok(text.includes(quotedText), '含引用条目全文');
    assert.match(text, /【任务说明】/, '含任务说明');
    assert.ok(text.includes('按引用里的方案改'), '任务说明全文在包里');
    assert.ok(text.includes('约束：只能改 relay-test.txt-CONS88'), '含钉住的约束');
    assert.ok(text.includes(env.project), '含项目目录');
    assert.ok(!text.includes('这句绝不能进执行包-UNIQUE77'), '未引用的讨论不进执行包');
  } finally { await svc.stop(); env.cleanup(); }
});
