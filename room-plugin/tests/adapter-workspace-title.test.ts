import test from 'node:test';
import assert from 'node:assert/strict';
import { PaseoAdapter, type CreateInput } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';

const input: CreateInput = { provider: 'claude', model: null, thinking: null, mode: 'plan', cwd: 'D:\\project', title: 'Claude · [讨论室] 补充设计', env: {}, idempotencyKey: 'room-create-p1' };

test('the dedicated workspace gets the participant title shown by the native sidebar', async () => {
  const calls: unknown[] = [];
  const adapter = new PaseoAdapter({ raw: {
    createAgent: async (options: unknown) => { calls.push(options); return { id: 'agent-1', workspaceId: 'workspace-1' }; },
    setWorkspaceTitle: async (id: string, title: string) => { calls.push([id, title]); },
  } } as unknown as WorkerConnection);
  assert.equal(await adapter.createAgent(input), 'agent-1');
  assert.deepEqual(calls, [
    { config: { provider: 'claude', cwd: 'D:\\project', title: input.title, modeId: 'plan' }, idempotencyKey: input.idempotencyKey },
    ['workspace-1', input.title],
  ]);
});

test('workspace naming errors surface and retry uses the same agent creation key', async () => {
  const keys: string[] = [];
  let attempts = 0;
  const adapter = new PaseoAdapter({ raw: {
    createAgent: async (options: { idempotencyKey: string }) => { keys.push(options.idempotencyKey); return { id: 'agent-1', workspaceId: 'workspace-1' }; },
    setWorkspaceTitle: async () => { if (++attempts === 1) throw new Error('workspace title unavailable'); },
  } } as unknown as WorkerConnection);
  await assert.rejects(adapter.createAgent(input), /workspace title unavailable/);
  assert.equal(await adapter.createAgent(input), 'agent-1');
  assert.deepEqual(keys, [input.idempotencyKey, input.idempotencyKey]);
});
