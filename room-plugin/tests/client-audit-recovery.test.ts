import test from 'node:test';
import assert from 'node:assert/strict';
import {QueryClient,QueryObserver} from '@tanstack/react-query';
import {createVerifiedPoll} from '../shared/core/freshness.ts';
import {createHostProbe,connectionExplanation} from '../shared/core/backend-connection.ts';
import * as cacheCore from '../shared/core/client-cache.ts';
import * as feedback from '../shared/core/decision-feedback.ts';
import {attentionEntries} from '../shared/core/attention-list.ts';
import {hookRuntime,clientModule,flushHooks} from './helpers/hook-runtime.ts';

const resourceKey=(p:any,r:string)=>['discussion-room',p.hostId,p.version,r];

test('valid slow replies are accepted without marking the connected backend as stopped',async()=>{
 let clock=0,release!:(value:any)=>void;
 const poll=createVerifiedPoll(()=>new Promise(r=>{release=r;}),()=>clock,()=>{});
 for(const latency of [3101,10000,15000]){
  const request=poll.refresh();await flushHooks();clock+=latency;poll.tick();
  assert.equal(poll.error,null,'slow alone is not a failed request');
  release({roomId:'r',baseSeq:latency});await request;
  assert.deepEqual(poll.data,{roomId:'r',baseSeq:latency});
  assert.equal(poll.failures,0);assert.equal(poll.freshness.get(clock).stale,false);
  assert.equal(connectionExplanation(poll.failures,'online'),null);
 }
});

test('successful actions reach the room refresh without waiting for unrelated options',async()=>{
 const runtime=hookRuntime(),partition=cacheCore.cachePartition({partitions:{}},'h','v');
 let actCompleted=false,runCompleted=false,roomRefreshes=0,optionsFetched=0;
 const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
 const optionsKey=resourceKey(partition,'controller-options');client.setQueryData(optionsKey,{existing:true});
 let releaseOptions!:(value:any)=>void;
 const observer=new QueryObserver(client,{queryKey:optionsKey,staleTime:Infinity,queryFn:()=>{optionsFetched++;return new Promise(r=>{releaseOptions=r;});}});
 const unsubscribe=observer.subscribe(()=>{});
 const mod=clientModule('client/controller-api.ts',{
  react:runtime.react,'./cache-scope.tsx':{useCachePartition:()=>partition,resourceKey},'../shared/core/client-cache.ts':cacheCore,
  '../shared/contracts.ts':{controllerActRpc:'act',controllerRequestRpc:'query'},
  './rpc.ts':{useRpc:()=>async()=>{actCompleted=true;return {ok:true,seq:2};}},
  '@tanstack/react-query':{useQueryClient:()=>client},'react-native':{AppState:{addEventListener:()=>({remove(){}})}},
  './api.ts':{newRequestId:()=>'audit-request',isTimeout:()=>false},'../shared/core/decision-feedback.ts':feedback,
 });
 try {
  const actions=runtime.render(()=>mod.useControllerActions('r',1));
  const result=actions.run('approve',{pendingId:'p1'},1).then((ok:boolean)=>{runCompleted=true;roomRefreshes++;return ok;});
  await flushHooks();
  assert.equal(actCompleted,true);assert.equal(runCompleted,true);assert.equal(roomRefreshes,1);
  assert.equal(optionsFetched,0);assert.equal(Object.keys(partition.requests).length,0);
  assert.equal(await result,true);
 } finally {releaseOptions?.({});unsubscribe();client.clear();runtime.dispose();}
});

test('explicit background pauses room requests; returning foreground verifies once',async()=>{
 const runtime=hookRuntime(),partition=cacheCore.cachePartition({partitions:{}},'h','v');let onState!:(s:string)=>void,calls=0;
 const cachedResource=clientModule('client/cached-resource.ts',{'../shared/core/client-cache.ts':cacheCore,'./cache-scope.tsx':{resourceKey},'../shared/core/cached-view.ts':await import('../shared/core/cached-view.ts')});
 const paseo={workspaces:{list:async()=>[]},getConnectionState:()=>({status:'connected'})};
 const mod=clientModule('client/verified-room.ts',{
  react:runtime.react,'react-native':{AppState:{currentState:'active',addEventListener:(_e:string,fn:(s:string)=>void)=>{onState=fn;return {remove(){}};}}},
  '@getpaseo/plugin/client':{usePaseo:()=>paseo},'@tanstack/react-query':{useQueryClient:()=>({removeQueries(){}})},
  './rpc.ts':{useRpc:()=>async()=>{calls++;return {view:{kind:'controller',roomId:'r',baseSeq:calls,controller:{agentId:'c'},lines:[],attention:[],attentionCount:0,waitingCount:0},error:null,worker:'w',resource:'r',workerInstance:'wi',viewRevision:String(calls),verifiedAt:Date.now()};}},
  '../shared/contracts.ts':{getRpc:{}},'../shared/core/attention-list.ts':{attentionEntries},
  '../shared/core/backend-connection.ts':{createHostProbe,connectionExplanation},'../shared/core/freshness.ts':{createVerifiedPoll},
  '../shared/core/client-cache.ts':cacheCore,'./cache-scope.tsx':{partitionFor:()=>partition},'./cached-resource.ts':cachedResource,'../shared/version.ts':{PLUGIN_VERSION:'v'},
 });
 try {
  runtime.render(()=>mod.useVerifiedRoom('h','r'));await flushHooks();assert.equal(calls,1);
  onState('background');await new Promise(r=>setTimeout(r,4250));
  assert.equal(calls,1,'no room RPC during two background polling periods');
  assert.equal(runtime.render(()=>mod.useVerifiedRoom('h','r')).stale,true);
  onState('active');onState('active');await flushHooks();
  assert.equal(calls,2,'one foreground transition has one physical refresh');
  assert.equal(runtime.render(()=>mod.useVerifiedRoom('h','r')).stale,false);
 } finally {runtime.dispose();}
});
