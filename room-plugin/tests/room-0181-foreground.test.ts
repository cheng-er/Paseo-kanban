import test from 'node:test';import assert from 'node:assert/strict';import {cachePartition} from '../shared/core/client-cache.ts';import * as cacheCore from '../shared/core/client-cache.ts';import * as feedback from '../shared/core/decision-feedback.ts';import {hookRuntime,clientModule,flushHooks} from './helpers/hook-runtime.ts';
// 0.18.1: each conversation card mounts useControllerActions; one foreground event used to make every
// card invalidate every task-board query and cancel-then-restart in-flight fetches.
test('0.18.1 one foreground event refreshes once across all cards and reuses in-flight fetches',async()=>{
 const listeners:((s:string)=>void)[]=[],calls:any[]=[];
 const partition=cachePartition({partitions:{}},'h','v'),runtime=hookRuntime();
 const module=clientModule('client/controller-api.ts',{react:runtime.react,'./cache-scope.tsx':{useCachePartition:()=>partition,resourceKey:(p:any,r:string)=>['discussion-room',p.hostId,p.version,r]},'../shared/core/client-cache.ts':cacheCore,'../shared/contracts.ts':{controllerActRpc:'act',controllerRequestRpc:'query'},'./rpc.ts':{useRpc:()=>async()=>({ok:true})},'@tanstack/react-query':{useQueryClient:()=>({invalidateQueries:async(...args:any[])=>{calls.push(args);}})},'react-native':{AppState:{addEventListener:(_e:string,f:(s:string)=>void)=>{listeners.push(f);return {remove(){}};}}},'./api.ts':{newRequestId:()=>'r',isTimeout:()=>true},'../shared/core/decision-feedback.ts':feedback});
 for(let i=0;i<40;i++)runtime.render(()=>module.useControllerActions('room'+i));
 await flushHooks();
 assert.ok(listeners.length>=40);
 listeners.forEach(f=>f('active'));
 assert.equal(calls.length,3);
 assert.deepEqual(calls.map(c=>c[0].queryKey[3]),['room:room0','list','binding']);
 assert.ok(calls.every(c=>c[0].queryKey[1]==='h'&&c[0].queryKey[2]==='v'));
 assert.equal(JSON.stringify(calls[0][1]),JSON.stringify({cancelRefetch:false}));
});
