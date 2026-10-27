import test from 'node:test';
import assert from 'node:assert/strict';
import { PaseoAdapter } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';
import { until } from './helpers/fake.ts';

test('G13: observation activates a daemon subscription, paginates snapshots, keeps concurrent updates, and releases its connection', async () => {
  const calls: unknown[] = [], snapshots: Map<string, unknown>[] = [], updates: string[] = [], gaps: string[] = [];
  let handler: (event: any) => void = () => {}, status: (value: any) => void = () => {}, closed = 0, listens = 0, cycle = 'boot-1';
  const a = { id: 'a', provider: 'claude', status: 'idle', pendingPermissions: [], labels: {}, cwd: 'D:/test' };
  const b = { ...a, id: 'b' }, late = { ...a, title: 'updated during pagination' };
  const connection = { status: 'connected', onStatus: (callback: typeof status) => { status = callback; return () => {}; }, close: async () => { closed++; },
    raw: { on: (callback: typeof handler) => { handler = callback; listens++; return () => { listens--; }; } },
    api: { agents: { list: async (options: any) => {
      calls.push(options);
      if (options.page?.cursor) { handler({ type: 'agent_update', payload: { kind: 'upsert', agent: late } }); return { entries: [{ agent: b }], pageInfo: { hasMore: false } }; }
      return { entries: [{ agent: a }], pageInfo: { hasMore: true, nextCursor: 'next' }, subscriptionId: 'owned-legacy' };
    } } } };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => cycle });
  const release = await adapter.observeAgents({ snapshot: map => { snapshots.push(map); }, update: (_, id) => { updates.push(id); }, error: reason => { gaps.push(reason); } });
  assert.equal((calls[0] as any).filter.includeArchived, true); assert.deepEqual((calls[0] as any).subscribe, {});
  assert.equal(snapshots[0].size, 2); assert.equal((snapshots[0].get('a') as any).title, late.title);
  assert.equal(adapter.isLive('a'), false, 'a list snapshot cannot grant timeline permission');
  status('disconnected'); cycle = 'boot-2'; status('connected');
  await until(() => snapshots.length === 2);
  assert.ok(gaps.some(g => /期间未观察/.test(g))); assert.ok(updates.includes('a'));
  await release(); assert.equal(closed, 1); assert.equal(listens, 0);
});

test('G16: timeline activity is observed only for live running sessions; metadata updates do not invent activity', async () => {
  let handler: (event: any) => void = () => {}, reads = 0;
  const activity: string[] = [], a = { id: 'a', provider: 'codex', status: 'running', pendingPermissions: [], labels: {}, title: 'old' };
  const connection = { status: 'connected', onStatus: () => () => {}, close: async () => {}, raw: { on: (h: typeof handler) => { handler = h; return () => {}; } },
    api: { agents: { list: async () => ({ entries: [{ agent: a }], pageInfo: { hasMore: false } }), ref: () => ({ timeline: { refetch: async () => { reads++; } } }) } } };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => 'boot-1' });
  const release = await adapter.observeAgents({ snapshot: () => {}, update: () => {}, error: () => {}, activity: (_, action) => { activity.push(action); } });
  const stream = { type: 'agent_stream', agentId: 'a', timestamp: '2026-10-03T00:00:00Z', event: { type: 'timeline', item: { type: 'tool_call', name: 'shell', title: 'write result', status: 'completed' } } };
  handler(stream); assert.equal(activity.length, 0);
  adapter.observeTurn('a'); handler(stream); await until(() => activity.length === 1); assert.match(activity[0], /write result/);
  handler({ type: 'agent_update', payload: { kind: 'upsert', agent: { ...a, title: 'new', updatedAt: new Date().toISOString() } } }); assert.equal(activity.length, 1);
  a.status = 'closed'; handler({ type: 'agent_update', payload: { kind: 'upsert', agent: a } }); handler(stream);
  assert.equal(activity.length, 1); assert.equal(reads, 0); await release();
});

test('G13/G10: a broken pagination cursor rejects the entire list instead of supplying a partial creation-recovery snapshot', async () => {
  const connection = { status: 'connected', api: { agents: { list: async () => ({ entries: [], pageInfo: { hasMore: true, nextCursor: 'again' } }) } } };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => 'boot-1' });
  await assert.rejects(adapter.listAgents(), /不完整快照/);
});
