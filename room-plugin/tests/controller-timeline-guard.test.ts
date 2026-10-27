import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PaseoAdapter } from '../server/adapter/paseo.ts';
import type { WorkerConnection } from '../server/adapter/connection.ts';

function fixture() {
  let epoch = 'boot-1', reads = 0, failSend = false;
  const agent = { id: 'a', status: 'idle', provider: 'claude', title: 'test', archivedAt: null, pendingPermissions: [], attentionReason: null };
  const connection = { status: 'connected', onStatus: () => () => {}, close: async () => {}, api: { agents: {
    list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false } }),
    ref: () => ({ timeline: { refetch: async () => { reads++; return { entries: [], hasOlder: false }; } }, archive: async () => undefined }),
  } }, raw: { on: () => () => {}, sendAgentMessage: async () => { if (failSend) throw Error('send failed'); }, fetchAgent: async () => ({ agent }) } };
  const adapter = new PaseoAdapter(connection as unknown as WorkerConnection, { epoch: () => epoch });
  return { adapter, agent, reads: () => reads, changeEpoch: () => { epoch = 'boot-2'; }, failSend: () => { failSend = true; } };
}

test('r2: stale idle list is closed and neither timeline reader touches the daemon', async () => {
  const f = fixture();
  assert.equal((await f.adapter.listAgents()).get('a')?.status, 'closed');
  await assert.rejects(f.adapter.readReply('a', 'm'), /关闭|启动周期/);
  await assert.rejects(f.adapter.readTurn('a', 't'), /关闭|启动周期/);
  assert.equal(f.reads(), 0);
});

test('A-I1/R506: a current subscription snapshot permits idle delivery but never timeline reading', async () => {
  const f = fixture();
  assert.equal(f.adapter.canSend('a'), false);
  await f.adapter.observeAgents({snapshot:()=>{},update:()=>{},error:()=>{}});
  assert.equal(f.adapter.canSend('a'), true);
  assert.equal(f.adapter.isLive('a'), false);
  await assert.rejects(f.adapter.readTurn('a', 't'), /关闭|启动周期/);
  assert.equal(f.reads(), 0);
  f.agent.status = 'running'; await f.adapter.listAgents(); assert.equal(f.adapter.canSend('a'), false);
  f.changeEpoch(); assert.equal(f.adapter.canSend('a'), false);
});

test('r2: observed turn permits reads, daemon cycle change clears evidence, reload has no observation', async () => {
  const f = fixture();
  f.adapter.observeTurn('a');
  await f.adapter.readTurn('a', 't');
  assert.equal(f.reads(), 1);
  f.changeEpoch();
  await assert.rejects(f.adapter.readTurn('a', 't'), /关闭|启动周期/);
  await assert.rejects(f.adapter.readReply('a', 'm'), /关闭|启动周期/);
  assert.equal(f.reads(), 1);
  f.adapter.observeTurn('a');
  await f.adapter.readTurn('a', 't2');
  assert.equal(f.reads(), 2);
  const reloaded = fixture(); // A new plugin has no observation, even in the same cycle.
  await assert.rejects(reloaded.adapter.readTurn('a', 't'), /关闭|启动周期/);
  assert.equal(reloaded.reads(), 0);
});

test('r2: successful dedupe and failed sends are not opening evidence; actual turn and observed close are', async () => {
  const f = fixture();
  f.failSend();
  await assert.rejects(f.adapter.send('a', 'hello', 'm'), /send failed/);
  await assert.rejects(f.adapter.readReply('a', 'm'), /关闭|启动周期/);
  assert.equal(f.reads(), 0);
  const sent = fixture();
  await sent.adapter.send('a', 'hello', 'm');
  await assert.rejects(sent.adapter.readReply('a', 'm'), /关闭|启动周期/);
  assert.equal(sent.reads(), 0);
  sent.adapter.observeTurn('a');
  await sent.adapter.readReply('a', 'm');
  assert.equal(sent.reads(), 1);
  sent.agent.status = 'closed';
  await sent.adapter.listAgents();
  await assert.rejects(sent.adapter.readReply('a', 'm'), /关闭|启动周期/);
  assert.equal(sent.reads(), 1);
});

test('r2: production timeline fetching only appears in the guarded adapter', () => {
  const root = path.resolve(import.meta.dirname, '..');
  function scan(dir: string): string[] { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? scan(path.join(dir, e.name)) : [path.join(dir, e.name)]); }
  for (const file of ['index.server.ts', ...['server', 'client', 'shared', 'commands', 'tools'].flatMap(d => scan(path.join(root, d)))]) {
    const absolute = path.isAbsolute(file) ? file : path.join(root, file);
    if (absolute === path.join(root, 'server/adapter/paseo.ts') || !/\.(?:tsx?|mjs|cjs)$/.test(absolute)) continue;
    assert.equal(/(?:\btimeline\.refetch\s*\(|\.fetchAgentTimeline\s*\(|\.fetchAgentTimelineItems\s*\()/.test(fs.readFileSync(absolute, 'utf8')), false, path.relative(root, absolute));
  }
});
