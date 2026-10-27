import test from 'node:test';import assert from 'node:assert/strict';
import {PaseoAdapter} from '../server/adapter/paseo.ts';
import type {WorkerConnection} from '../server/adapter/connection.ts';
test('A-B2/R503: explicitly disabled providers report disabled even when omitted from availability',async()=>{
 let lists=0;
 const connection={raw:{getDaemonConfig:async()=>({config:{providers:{codex:{enabled:false}}}})},api:{providers:{listAvailable:async()=>{lists++;return{providers:[],error:null};}}}} as unknown as WorkerConnection;
 const adapter=new PaseoAdapter(connection);
 await assert.rejects(adapter.assertProvider('codex'),/未启用/);assert.equal(lists,0);
 await assert.rejects(adapter.assertProvider('missing'),/不存在/);assert.equal(lists,1);
});
