import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { until } from './helpers/fake.ts';
import { validateEvents } from '../shared/core/validate.ts';
import { finalizeEvent, type RoomEvent } from '../shared/core/record.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';
import { Room, RoomStore } from '../server/store.ts';
import { ControllerService } from '../server/controller.ts';
import { initialControllerState, reduceController } from '../shared/core/controller.ts';
import { roundDispatchProgress } from '../shared/core/dispatch-progress.ts';

function view(f: Awaited<ReturnType<typeof controllerFixture>>, room: Room) {
  return buildControllerView(room.state, room.events, undefined, f.service.health());
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

test('0.14: reused sessions skip workspace and historical initial dispatch clocks survive resume', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'reuse', tier: '复杂', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], first = line.rounds[0];
    await until(() => first.sent && f.fake.agents.get(first.agentId!)!.status === 'idle');
    const original = view(f, room).lines[0].rounds[0].dispatch!;
    await f.service.rework(room, line.id, f.brief, false);
    const reused = line.rounds[1];
    await until(() => reused.sent && f.fake.agents.get(reused.agentId!)!.status === 'idle');
    assert.equal(reused.newSession, false);
    assert.equal(reused.agentId, first.agentId);
    const projected = view(f, room).lines[0].rounds[1].dispatch!;
    assert.equal(projected.outcome, 'sent');
    assert.deepEqual(projected.steps.map(s => s.state), ['done', 'skipped', 'done', 'done']);
    assert.deepEqual(projected.steps[1], { key: 'workspace', state: 'skipped', startedAt: null, endedAt: null, detail: null });
    assert.equal(room.events.some(e => e.event === 'round_step_started' && e.round === 2 && e.step === 'workspace'), false);
    assert.deepEqual(view(f, room).lines[0].rounds[0].dispatch, original, 'old rounds retain their small progress object');
    // An interrupted round resumes the same initial dispatch; this must not append new starts.
    room.append({ event: 'round_interrupted', line_id: line.id, round: 2, action: 'interrupted', elapsed_ms: 0 });
    const before = projected.steps.map(s => [s.startedAt, s.endedAt]);
    await f.service.resume(room, line.id);
    await until(() => !!reused.resume?.sent);
    assert.deepEqual(view(f, room).lines[0].current!.dispatch!.steps.map(s => [s.startedAt, s.endedAt]), before);
    assert.equal(room.events.filter(e => e.event === 'round_step_started' && e.round === 2).length, 3);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

for (const failedStep of ['config', 'workspace', 'session', 'send'] as const) test(`0.14 R1: ${failedStep} failure keeps existing disposition and error reporting`, async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const reports: unknown[] = [], report = f.service.reportError.bind(f.service);
    f.service.reportError = (...args) => { reports.push(args[0]); report(...args); };
    const fail = async (reason: string): Promise<never> => {
      // The error must be later than the real step start, not in the same clock tick.
      await new Promise(resolve => setTimeout(resolve, 5));
      throw Error(reason);
    };
    // 0.18 presets: r1 initial invalid configs reject before planning; this checks a later host change.
    if (failedStep === 'config') {const kick=f.service.kickRound.bind(f.service);f.service.kickRound=(...args)=>{f.fake.modelLists.codex={models:[{id:'other-model',label:'Other'}]};kick(...args);};}
    if (failedStep === 'workspace') f.fake.createWorkspace = () => fail('permission denied creating workspace');
    // The existing session catch rethrows Plugin stopped without aborting or declaring an unknown receipt.
    if (failedStep === 'session') f.fake.createAgent = () => fail('Plugin stopped');
    if (failedStep === 'send') f.fake.send = () => fail('permission denied sending task');
    await f.service.dispatch(room, { title: 'fail', tier: '复杂', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => failedStep === 'config' ? !!round.aborted : round.phase === 'error' || !!round.aborted);
    const progress = view(f, room).lines[0].current!.dispatch!;
    const index = ['config', 'workspace', 'session', 'send'].indexOf(failedStep);
    assert.equal(progress.outcome, failedStep === 'config' ? 'aborted' : 'failed');
    assert.deepEqual(progress.steps.map(s => s.state), progress.steps.map((_, i) => i < index ? 'done' : i === index ? 'failed' : 'todo'));
    assert.equal(round.sent, false);
    if (failedStep === 'config') {
      assert.match(round.aborted!, /档位核对失败/);
      assert.equal(progress.steps[index].endedAt, room.events.find(e => e.event === 'round_aborted')!.ts);
    } else {
      assert.equal(round.aborted, null);
      assert.equal(round.dispatchUnknown ?? null, null);
      const error = room.events.findLast(e => e.event === 'round_progress' && e.phase === 'error')!;
      assert.equal(progress.steps[index].endedAt, error.ts);
      assert.match(progress.steps[index].detail!, /派出失败，待处理/);
      assert.equal(reports.length, 1, 'kickRound must still report the failure');
      assert.match(String(reports[0]), /返工、改派或放弃/);
      assert.equal(f.service.health(room.id).error, reports[0]);
      assert.equal(room.events.some(e => e.event === 'round_aborted'), false);
    }
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14 R1: failure clocks use the latest error strictly after the latest step start', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.fake.createWorkspace = async () => { throw Error('permission denied'); };
    await f.service.dispatch(room, { title: 'clock ordering', tier: '复杂', workdir: f.copy, brief: f.brief });
    await until(() => room.state.controller!.lines[0].rounds[0].phase === 'error');
    const start = room.events.findLast(e => e.event === 'round_step_started')!;
    const state = initialControllerState();
    for (const event of room.events.slice(0, start.seq)) reduceController(state, event);
    const round = state.lines[0].rounds[0];
    const at = (offset: number) => new Date(Date.parse(start.ts) + offset).toISOString();
    const fold = (draft: Parameters<typeof finalizeEvent>[0], offset: number) => reduceController(state, finalizeEvent(draft, room.id, start.seq + offset + 1, at(offset)));
    fold({ event: 'round_progress', line_id: 'L1', round: 1, phase: 'error', action: 'equal clock' }, 0);
    assert.equal(roundDispatchProgress(round, f.copy).outcome, 'in_progress', 'equal timestamps do not satisfy later-than');
    fold({ event: 'round_progress', line_id: 'L1', round: 1, phase: 'error', action: 'first failure' }, 1);
    fold({ event: 'round_progress', line_id: 'L1', round: 1, phase: 'error', action: 'latest failure' }, 2);
    fold({ event: 'round_progress', line_id: 'L1', round: 1, phase: 'queued', action: 'unrelated status' }, 3);
    const failed = roundDispatchProgress(round, f.copy);
    assert.equal(failed.outcome, 'failed');
    assert.equal(failed.steps[1].endedAt, at(2));
    assert.match(failed.steps[1].detail!, /latest failure/);
    fold({ event: 'round_workspace', line_id: 'L1', round: 1, workspace_id: 'recovered-workspace', owned: true }, 4);
    fold({ event: 'round_workspace_ready', line_id: 'L1', round: 1 }, 5);
    fold({ event: 'round_step_started', line_id: 'L1', round: 1, step: 'session' }, 6);
    const retrying = roundDispatchProgress(round, f.copy);
    assert.equal(retrying.outcome, 'in_progress');
    assert.deepEqual(retrying.steps.map(s => s.state), ['done', 'done', 'current', 'todo']);
    assert.equal(retrying.steps[2].endedAt, null);
  } finally { f.cleanup(); }
});

test('0.14 R1: failed dispatch replays after restart and a newer step clears failure before sent', async () => {
  const f = await controllerFixture(), blocked = gate();
  let reopened: Room | undefined;
  try {
    const room = await f.service.create(f.spec), createWorkspace = f.fake.createWorkspace.bind(f.fake);
    f.fake.createWorkspace = async () => { await new Promise(resolve => setTimeout(resolve, 5)); throw Error('permission denied creating workspace'); };
    await f.service.dispatch(room, { title: 'failed restart', tier: '复杂', workdir: f.copy, brief: f.brief });
    const round = room.state.controller!.lines[0].rounds[0];
    await until(() => round.phase === 'error');
    const before = view(f, room).lines[0].current!.dispatch!;
    assert.equal(before.outcome, 'failed');
    assert.equal(round.aborted, null);
    room.close();
    f.fake.createWorkspace = createWorkspace;
    f.fake.createGate = blocked.promise;
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    reopened = store.get(room.id)!;
    assert.equal(reopened.readOnlyReason, null);
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    const projected = () => buildControllerView(reopened!.state, reopened!.events, undefined, next.health()).lines[0].current!.dispatch!;
    assert.deepEqual(projected(), before, 'failure and its stopped clock survive ledger replay');
    const creates = f.fake.createEntered;
    next.recordsLoaded(); await next.restore();
    await until(() => f.fake.createEntered > creates);
    assert.equal(projected().outcome, 'in_progress');
    assert.deepEqual(projected().steps.map(s => s.state), ['done', 'done', 'current', 'todo']);
    assert.equal(projected().steps[1].startedAt, before.steps[1].startedAt, 'workspace retry keeps its original start');
    assert.equal(projected().steps[2].endedAt, null);
    blocked.release();
    await until(() => reopened!.state.controller!.lines[0].rounds[0].sent);
    assert.equal(projected().outcome, 'sent');
    assert.ok(projected().steps.every(s => s.state === 'done'));
    assert.equal(reopened.events.filter(e => e.event === 'round_step_started').length, 4);
    assert.equal(reopened.events.some(e => e.event === 'round_aborted'), false);
    assert.deepEqual(validateEvents(reopened.events), []);
  } finally { blocked.release(); reopened?.close(); f.cleanup(); }
});

test('0.14: stopping during workspace creation fails the current step without starting session or send', async () => {
  const f = await controllerFixture(), blocked = gate();
  try {
    const room = await f.service.create(f.spec), create = f.fake.createWorkspace.bind(f.fake);
    let entered = false;
    f.fake.createWorkspace = async (...args) => { entered = true; await blocked.promise; return create(...args); };
    await f.service.dispatch(room, { title: 'stop', tier: '复杂', workdir: f.copy, brief: f.brief });
    await until(() => entered);
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    assert.equal(view(f, room).lines[0].current!.dispatch!.steps[1].state, 'current');
    await f.service.stop(room, line.id);
    blocked.release();
    await assert.rejects(f.service.ensureRound(room, line, round), /中止/);
    const progress = view(f, room).lines[0].current!.dispatch!;
    assert.equal(progress.outcome, 'aborted');
    assert.deepEqual(progress.steps.map(s => s.state), ['done', 'failed', 'todo', 'todo']);
    assert.equal(f.fake.agents.size, 1);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { blocked.release(); f.cleanup(); }
});

test('0.14: unknown send receipts stay unknown; retry keeps clocks and marks sent only on a receipt', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.fake.injected.set('*', 'agent_request_outcome_unknown');
    await f.service.dispatch(room, { title: 'unknown', tier: '复杂', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.dispatchUnknown);
    const progress = view(f, room).lines[0].current!.dispatch!;
    assert.equal(progress.outcome, 'unknown');
    assert.equal(round.sent, false);
    assert.deepEqual(progress.steps.map(s => s.state), ['done', 'done', 'done', 'current']);
    assert.equal(progress.steps[3].endedAt, null);
    const startedAt = progress.steps[3].startedAt;
    f.fake.injected.clear();
    await f.service.retryDispatch(room, line.id);
    await until(() => round.sent);
    const sent = view(f, room).lines[0].current!.dispatch!;
    assert.equal(sent.outcome, 'sent');
    assert.equal(sent.steps[3].startedAt, startedAt);
    assert.equal(room.events.filter(e => e.event === 'round_step_started').length, 4);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14: a definite abort supersedes an earlier unknown workspace receipt', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    f.fake.workspaceReceiptsLost = 1;
    await f.service.dispatch(room, { title: 'unknown then abort', tier: '复杂', workdir: f.copy, brief: f.brief });
    const line = room.state.controller!.lines[0], round = line.rounds[0];
    await until(() => !!round.dispatchUnknown);
    assert.equal(view(f, room).lines[0].current!.dispatch!.outcome, 'unknown');
    await f.service.stop(room, line.id);
    const progress = view(f, room).lines[0].current!.dispatch!;
    assert.equal(progress.outcome, 'aborted');
    assert.deepEqual(progress.steps.map(s => s.state), ['done', 'failed', 'todo', 'todo']);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14: workspace restart replays a current step and finishes registration before becoming ready', async () => {
  const f = await controllerFixture(), recovering = gate();
  let reopened: Room | undefined;
  try {
    const room = await f.service.create(f.spec), list = f.fake.listWorkspaces.bind(f.fake);
    let crashed = false;
    f.fake.listWorkspaces = async () => {
      if (room.state.controller!.lines[0]?.rounds[0]?.workspaceId) {
        crashed = true;
        // Simulate the crashed executor: it never returns or writes again after this await.
        await new Promise<void>(() => {});
      }
      return list();
    };
    await f.service.command({ requestId: 'workspace-restart', roomId: room.id, command: 'dispatch', line: null,
      callerId: room.state.controller!.agentId, options: { title: 'restart', tier: '复杂', workdir: f.copy, brief: f.brief } });
    await until(() => crashed);
    const before = view(f, room).lines[0].current!.dispatch!;
    assert.deepEqual(before.steps.map(s => s.state), ['done', 'current', 'todo', 'todo']);
    assert.equal(room.events.some(e => e.event === 'round_workspace_ready'), false);
    room.close();
    f.fake.listWorkspaces = list;
    const directory = f.fake.workspaceDirectory.bind(f.fake);
    let resumed = false;
    f.fake.workspaceDirectory = async id => { resumed = true; await recovering.promise; return directory(id); };
    const store = new RoomStore(() => {}); store.loadAll(() => {});
    reopened = store.get(room.id)!;
    assert.ok(reopened);
    assert.equal(reopened.readOnlyReason, null);
    const next = new ControllerService({ adapter: f.fake, store, catalog: f.catalog, commandPath:f.service.commandPath,tierSettings:f.service.tierSettings });
    next.recordsLoaded(); await next.restore();
    await until(() => resumed);
    const replayed = buildControllerView(reopened.state, reopened.events, undefined, next.health()).lines[0].current!.dispatch!;
    assert.equal(replayed.outcome, 'in_progress');
    assert.equal(replayed.steps[1].state, 'current');
    assert.equal(replayed.steps[1].startedAt, before.steps[1].startedAt);
    assert.ok(reopened.events.some(e => e.event === 'round_project_created'));
    assert.equal(reopened.events.some(e => e.event === 'round_workspace_ready'), false, 'verification is still blocked');
    recovering.release();
    await until(() => reopened!.state.controller!.lines[0].rounds[0].sent);
    assert.equal(buildControllerView(reopened.state, reopened.events, undefined, next.health()).lines[0].current!.dispatch!.outcome, 'sent');
    assert.equal(reopened.events.filter(e => e.event === 'round_step_started').length, 4);
    assert.deepEqual(validateEvents(reopened.events), []);
  } finally { recovering.release(); reopened?.close(); f.cleanup(); }
});

test('0.14: 0.13.2 and earlier ledgers replay writable with inferred completion and null start clocks', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'legacy', tier: '复杂', workdir: f.copy, brief: f.brief });
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    for (const version of ['0.13.2', '0.11.0']) {
      const omitted = new Set(['round_step_started', 'round_workspace_ready']);
      if (version === '0.11.0') for (const name of ['round_config_checked', 'round_config_verified', 'round_receipt_planned', 'round_git_planned', 'round_session_name_planned', 'round_project_created', 'round_workspace_intended', 'room_timezone_set']) omitted.add(name);
      const dir = path.join(f.home, 'legacy-' + version); fs.mkdirSync(dir);
      const events = room.events.filter(e => !omitted.has(e.event)).map((event, i) => {
        const e = structuredClone(event);
        e.seq = i + 1;
        if (e.event === 'round_config_checked') delete e.display_name;
        if (e.event === 'room_created') { e.plugin_version = version; e.record_dir = dir; e.protocol = version === '0.11.0' ? 'controller-1' : 'controller-2'; }
        return e;
      });
      fs.writeFileSync(path.join(dir, 'room.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n');
      const replayed = new Room(dir, fs.readFileSync(path.join(dir, 'room.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as RoomEvent), () => {});
      try {
        assert.equal(replayed.readOnlyReason, null, version);
        replayed.assertWritable();
        assert.deepEqual(validateEvents(replayed.events), [], version);
        const progress = view(f, replayed).lines[0].current!.dispatch!;
        assert.equal(progress.outcome, 'sent');
        assert.ok(progress.steps.every(s => s.state === 'done' && s.startedAt === null));
        assert.equal(progress.steps[1].endedAt, null, 'old ledger has no exact workspace-ready timestamp');
        assert.equal(progress.steps[2].endedAt, replayed.state.controller!.lines[0].rounds[0].startedAt);
        if (version === '0.11.0') assert.equal(progress.steps[0].endedAt, null);
      } finally { replayed.close(); }
    }
  } finally { f.cleanup(); }
});

test('0.14: an approved round retains the original request acceptance time', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const pending = await f.service.command({ requestId: 'approval-clock', roomId: room.id, command: 'dispatch', line: null,
      callerId: room.state.controller!.agentId, options: { title: 'approve', tier: '高风险', workdir: f.copy, brief: f.brief } });
    const accepted = view(f, room).pending[0].dispatch!.acceptedAt;
    await f.service.decide(room, pending.pendingId!, true, 'approved', room.state.lastSeq, 'separate-approval-id');
    await until(() => !!room.state.controller!.lines[0]?.rounds[0]?.sent);
    const round = room.state.controller!.lines[0].rounds[0];
    assert.equal(round.commandId, 'separate-approval-id');
    assert.equal(round.approvalPendingId, pending.pendingId);
    assert.equal(view(f, room).lines[0].current!.dispatch!.acceptedAt, accepted);
    assert.equal(view(f, room).lines[0].current!.dispatch!.outcome, 'sent');
    assert.equal(view(f, room).lines[0].current!.dispatch!.steps[0].detail, 'Opus 5.5');
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14: every step is current before its boundary, done afterward, with monotonic real timestamps', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), append = room.append.bind(room);
    const trace: {event: string; step?: string; progress: unknown}[] = [];
    room.append = draft => {
      const event = append(draft);
      if (['round_step_started', 'round_config_checked', 'round_workspace_ready', 'round_started', 'round_sent'].includes(event.event))
        trace.push({ event: event.event, step: event.event === 'round_step_started' ? event.step : undefined, progress: view(f, room).lines[0].current!.dispatch });
      return event;
    };
    await f.service.command({ requestId: 'progress-view', roomId: room.id, command: 'dispatch', line: null,
      callerId: room.state.controller!.agentId, options: { title: 'progress', tier: '复杂', workdir: f.copy, brief: f.brief } });
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    const current = view(f, room).lines[0].current!, progress = current.dispatch!;
    assert.ok(progress, 'the round exposes dispatch progress');
    assert.equal(progress.outcome, 'sent');
    assert.equal(progress.acceptedAt, room.events.find(e => e.event === 'command_accepted')!.ts);
    assert.equal(current.plannedAt, room.events.find(e => e.event === 'round_planned')!.ts);
    assert.equal(current.startedAt, room.events.find(e => e.event === 'round_started')!.ts);
    let previous = Date.parse(progress.acceptedAt!);
    for (const [i, step] of progress.steps.entries()) {
      assert.equal(step.state, 'done');
      assert.ok(Date.parse(step.startedAt!) >= previous);
      assert.ok(Date.parse(step.endedAt!) >= Date.parse(step.startedAt!));
      previous = Date.parse(step.endedAt!);
      const atStart = trace.find(t => t.event === 'round_step_started' && t.step === step.key)!.progress as typeof progress;
      assert.deepEqual(atStart.steps.map(s => s.state), progress.steps.map((_, j) => j < i ? 'done' : j === i ? 'current' : 'todo'));
      assert.equal(atStart.outcome, 'in_progress');
      const endEvent = ['round_config_checked', 'round_workspace_ready', 'round_started', 'round_sent'][i];
      const atEnd = trace.find(t => t.event === endEvent)!.progress as typeof progress;
      assert.equal(atEnd.steps[i].state, 'done');
    }
    assert.equal(progress.steps[0].detail, 'Sol');
    assert.equal(progress.steps[1].detail, f.copy);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14: ensureRound records each dispatch start and workspace readiness in causal order', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.command({ requestId: 'progress-normal', roomId: room.id, command: 'dispatch', line: null,
      callerId: room.state.controller!.agentId, options: { title: 'progress', tier: '复杂', workdir: f.copy, brief: f.brief } });
    const round = room.state.controller!.lines[0].rounds[0];
    await until(() => round.sent);
    const events = room.events.filter(e => 'line_id' in e && e.line_id === 'L1' && 'round' in e && e.round === 1);
    const starts = events.filter(e => e.event === 'round_step_started');
    assert.deepEqual(starts.map(e => e.step), ['config', 'workspace', 'session', 'send']);
    const names = events.map(e => String(e.event));
    assert.ok(names.indexOf('round_workspace_ready') > names.indexOf('round_project_created'));
    assert.ok(names.indexOf('round_workspace_ready') < names.indexOf('round_started'));
    assert.equal(round.acceptedAt, room.events.find(e => e.event === 'command_accepted')!.ts);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});

test('0.14: validation rejects duplicate starts, invalid steps and starts after sent (also after resume)', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    await f.service.dispatch(room, { title: 'validation', tier: '复杂', workdir: f.copy, brief: f.brief });
    await until(() => room.state.controller!.lines[0].rounds[0].sent);
    const start = room.events.find(e => e.event === 'round_step_started')!;
    const prefix = room.events.slice(0, start.seq);
    const duplicate = finalizeEvent({ event: 'round_step_started', line_id: 'L1', round: 1, step: 'config' }, room.id, prefix.length + 1, start.ts);
    assert.match(validateEvents([...prefix, duplicate]).map(e => e.message).join('\n'), /同一步不能重复/);
    const later = finalizeEvent({ event: 'round_step_started', line_id: 'L1', round: 1, step: 'send' }, room.id, room.events.length + 1, room.state.lastTs);
    assert.match(validateEvents([...room.events, later]).map(e => e.message).join('\n'), /已送出的轮次不能开始/);
    const invalid = { ...duplicate, step: 'invalid' } as unknown as RoomEvent;
    assert.match(validateEvents([...prefix, invalid]).map(e => e.message).join('\n'), /派出步骤无效/);
    const resumed = finalizeEvent({ event: 'round_resumed', line_id: 'L1', round: 1, message_id: 'resume', text: 'continue', epoch: 'fake' }, room.id, later.seq, later.ts);
    assert.match(validateEvents([...room.events, resumed, { ...later, seq: later.seq + 1 }]).map(e => e.message).join('\n'), /已送出的轮次不能开始/);
  } finally { f.cleanup(); }
});

test('0.14: pending approval and both rejection paths expose outcomes without inventing rounds or starts', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec);
    const request = { requestId: 'progress-approval', roomId: room.id, command: 'dispatch', line: null,
      callerId: room.state.controller!.agentId, options: { title: 'approval', tier: '高风险', workdir: f.copy, brief: f.brief } };
    const pending = await f.service.command(request);
    assert.equal(pending.status, 'pending');
    const progress = view(f, room).pending[0].dispatch!;
    assert.equal(progress.outcome, 'pending_approval');
    assert.equal(progress.acceptedAt, room.events.find(e => e.event === 'command_accepted')!.ts);
    assert.ok(progress.steps.every(s => s.state === 'todo' && s.startedAt === null && s.endedAt === null));
    await f.service.decide(room, pending.pendingId!, false, 'do not dispatch');
    const rejected = view(f, room).decided![0].dispatch!;
    assert.equal(rejected.outcome, 'rejected');
    assert.deepEqual(rejected.steps, progress.steps);
    assert.equal(room.state.controller!.lines.length, 0);
    const denied = await f.service.command({ ...request, requestId: 'progress-rejected', options: { ...request.options, workdir: f.project } });
    assert.equal(denied.status, 'rejected');
    assert.equal(view(f, room).conversation.find(e => e.title === '派活未发出')!.dispatch!.outcome, 'rejected');
    assert.equal(room.events.some(e => e.event === 'round_step_started'), false);
    assert.deepEqual(validateEvents(room.events), []);
  } finally { f.cleanup(); }
});
