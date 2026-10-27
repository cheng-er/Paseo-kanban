import test from 'node:test';
import assert from 'node:assert/strict';
import {parseArgs,execute} from '../commands/room-line.mjs';
import {CONTRACT_VERSION,PLUGIN_VERSION} from '../shared/version.ts';
test('T752 health needs no room or caller and emits the fixed JSON shape',async()=>{
 assert.equal(parseArgs(['health','--json']).roomId,null);
 const result=await execute(['health','--json'],{env:{},invoke:async input=>{
  assert.equal(input.command,'health');
  return {contractVersion:CONTRACT_VERSION,pluginVersion:PLUGIN_VERSION,workerStatus:'connected',controller:{ready:true}};
 }});
 assert.deepEqual(result,{ok:true,contractVersion:CONTRACT_VERSION,pluginVersion:PLUGIN_VERSION,worker:'online'});
});
test('T752 health refuses unhealthy workers and times out without a response',async()=>{
 await assert.rejects(execute(['health'],{invoke:async()=>({contractVersion:CONTRACT_VERSION,pluginVersion:PLUGIN_VERSION,workerStatus:'disconnected',controller:{ready:false}})}),/后台/);
 await assert.rejects(execute(['health','--timeout','0.02'],{invoke:()=>new Promise(()=>{})}),/超时/);
 assert.throws(()=>parseArgs(['health','--timeout','NaN']));
 assert.throws(()=>parseArgs(['health','--room','bad']));
});
