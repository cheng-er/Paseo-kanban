import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execute, parseArgs } from '../commands/room-line.mjs';

test('G12/G14: timeout preserves a printable command number and retries use the same number', async () => {
  const requests = [], args = ['dispatch', '--room', '11111111-2222-4333-8444-555555555555', '--brief', path.resolve('b'), '--tier', 't', '--workdir', path.resolve('w'), '--title', 'x', '--command-id', 'cmd-retained'];
  await assert.rejects(execute(args, { invoke: async input => { requests.push(input); throw Error('Plugin RPC timed out'); } }), /结果未确认.*cmd-retained/);
  await execute(args, { invoke: async input => { requests.push(input); return { ok: true }; } });
  assert.equal(requests[0].requestId, requests[1].requestId);
  const queried = await execute(['status', '--room', '11111111-2222-4333-8444-555555555555', '--command-id', 'cmd-retained'], { invoke: async input => ({ok: true, ...input}) });
  assert.equal(queried.queryId, 'cmd-retained');
  await assert.rejects(execute(['status', '--room', '11111111-2222-4333-8444-555555555555'], { invoke: async () => { throw Error('Plugin stopped: discussion-room'); } }), /插件正在重载，请稍后重试/);
  assert.throws(() => parseArgs(['status', '--room', '11111111-2222-4333-8444-555555555555', '--command-id', '../bad']), /编号/);
});

test('A-I2/R503: caller preserves explicit absolute task paths before RPC', async () => {
  const args=['dispatch','--room','11111111-2222-4333-8444-555555555555','--brief',path.resolve('./brief.md'),'--tier','标准','--workdir',path.resolve('../copy'),'--title','路径'];
  let actual;
  await execute(args,{invoke:async input=>{actual=input;return {ok:true};}});
  assert.equal(actual.options.brief,path.resolve(process.cwd(),'./brief.md'));
  assert.equal(actual.options.workdir,path.resolve(process.cwd(),'../copy'));
});
