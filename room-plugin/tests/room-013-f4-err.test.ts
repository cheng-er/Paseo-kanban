import test from 'node:test';
import assert from 'node:assert/strict';
import { cachePartition } from '../shared/core/client-cache.ts';
import * as cacheCore from '../shared/core/client-cache.ts';
import * as feedback from '../shared/core/decision-feedback.ts';
import { hookRuntime, clientModule, flushHooks } from './helpers/hook-runtime.ts';

// F4-err: a rejected action's red text clears when the room state moves on or after 15 s, and can be closed.
function actionClient(call: any, seq: () => number | undefined) {
  const runtime = hookRuntime(), partition = cachePartition({ partitions: {} }, 'h', 'v');
  let next = 0;
  const module = clientModule('client/controller-api.ts', { react: runtime.react, './cache-scope.tsx': { useCachePartition: () => partition, resourceKey:(p:any,r:string)=>['discussion-room',p.hostId,p.version,r] }, '../shared/core/client-cache.ts': cacheCore, '../shared/contracts.ts': { controllerActRpc: 'act', controllerRequestRpc: 'query' }, './rpc.ts': { useRpc: (contract: any) => contract === 'act' ? call : async () => ({ status: 'missing', reply: null, error: null }) }, '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: async () => {} }) }, 'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } }, './api.ts': { newRequestId: () => 'req-' + (++next), isTimeout: () => true }, '../shared/core/decision-feedback.ts': feedback });
  return { ...runtime, module, read: () => runtime.render(() => module.useControllerActions('room', seq())) };
}
const rejected = async () => ({ ok: false, seq: 20, code: 'rejected', error: '房间已变化', duplicate: false });

test('F4-err a rejected action clears once the room state moves past the seq it was rejected at', async () => {
  let seq = 18;
  const c = actionClient(rejected, () => seq);
  try {
    assert.equal(await c.read().run('pause', {}, 18), false);
    assert.equal(c.read().error, '房间已变化');
    seq = 20; c.read(); c.read();
    assert.equal(c.read().error, '房间已变化', 'catching up to the seq the rejection saw is not a change');
    seq = 21; c.read(); c.read();
    assert.equal(c.read().error, null, 'a newer room state clears it');
  } finally { c.dispose(); }
});

test('F4-err a rejected action can be closed by hand, and a new action starts clean', async () => {
  const c = actionClient(rejected, () => 20);
  try {
    await c.read().run('pause', {}, 20);
    assert.equal(c.read().error, '房间已变化');
    c.read().dismissError();
    assert.equal(c.read().error, null);
  } finally { c.dispose(); }
});

test('F4-err a rejected action clears by itself after 15 seconds when nothing else happens', async () => {
  const c = actionClient(rejected, () => 20);
  try {
    assert.equal(c.module.REJECTION_MS, 15000);
    await c.read().run('pause', {}, 20);
    c.read();
    await new Promise(resolve => setTimeout(resolve, 14000));
    assert.equal(c.read().error, '房间已变化', 'still there before 15 s');
    await new Promise(resolve => setTimeout(resolve, 1300));
    await flushHooks();
    assert.equal(c.read().error, null, 'gone after 15 s');
  } finally { c.dispose(); }
});

test('F4-err an unconfirmed result is not a rejection and stays until its request lands', async () => {
  let seq = 5;
  const c = actionClient(async () => { throw Error('timeout'); }, () => seq);
  try {
    await c.read().run('pause', {}, 5);
    assert.match(c.read().error, /结果未确认/);
    seq = 9; c.read(); c.read();
    assert.match(c.read().error, /结果未确认/);
  } finally { c.dispose(); }
});
