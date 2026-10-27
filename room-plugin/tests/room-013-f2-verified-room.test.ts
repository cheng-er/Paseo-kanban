import {attentionEntries} from '../shared/core/attention-list.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {hookRuntime,clientModule,flushHooks} from './helpers/hook-runtime.ts';
import {cachePartition,readResource,putResource} from '../shared/core/client-cache.ts';
import {acceptRoomReply} from '../shared/core/cached-view.ts';
import {createHostProbe,connectionExplanation} from '../shared/core/backend-connection.ts';
import {createVerifiedPoll} from '../shared/core/freshness.ts';

// The same production fetch path (client/cached-resource.ts), kept in sync line for line; only the
// host boundaries around it are mocked.
const cachedResource={
 async fetchRoomResource(partition:any,roomId:string,call:(i:unknown)=>Promise<any>,evict?:(id:string)=>void){
  const snapshot=readResource<any>(partition,'room:'+roomId);
  const response=await call({roomId,...(snapshot?.revision&&snapshot.worker?{knownRevision:snapshot.revision,knownWorker:snapshot.worker}:{})});
  const data=acceptRoomReply(roomId,response,snapshot);
  for(const id of putResource(partition,'room:'+roomId,{data,updatedAt:Date.now(),worker:response.workerInstance??null,revision:response.viewRevision??null}))evict?.(id);
  return data;
 },
 evictQueryRoom(){},
};

function makeView(roomId:string,extra:Record<string,unknown>={}){return {kind:'controller',roomId,baseSeq:1,controller:{agentId:'c1'},lines:[{id:'L1',title:'线',rounds:[{agentId:'a1'}]}],notices:[],pending:[],attention:[],attentionCount:0,...extra};}
function wireReply(view:Record<string,unknown>,revision='rev1'){return {view,error:null,worker:'w',resource:(view as any).roomId,workerInstance:'inst1',viewRevision:revision,verifiedAt:Date.now(),unchanged:false};}

function mount(opts:{roomId:string;reply:(input:any)=>Promise<any>;appState?:{addEventListener(t:string,f:(s:string)=>void):{remove():void}};partitionHost?:string}){
 const rt=hookRuntime();
 const partition=cachePartition({partitions:{}},opts.partitionHost??'h1','0.13.0-test');
 const connListeners:((s:string)=>void)[]=[],agentListeners:((u:any)=>void)[]=[];
 let connStatus='connected';
 const makePaseo=()=>({workspaces:{list:async()=>[]},getConnectionState:()=>({status:connStatus}),subscribeConnectionStatus:(fn:(s:string)=>void)=>{connListeners.push(fn);return()=>{}},agents:{subscribe:(fn:(u:any)=>void)=>{agentListeners.push(fn);return()=>{}}}});
 let paseo=makePaseo();
 const stateListeners:{change?:(s:string)=>void}={};
 const mod=clientModule('client/verified-room.ts',{
  react:rt.react,
  'react-native':{AppState:{addEventListener:opts.appState??((t:string,f:(s:string)=>void)=>(stateListeners.change=f,{remove(){}}))}},
  '@getpaseo/plugin/client':{usePaseo:()=>paseo},
  '@tanstack/react-query':{useQueryClient:()=>({removeQueries(){}})},
  './rpc.ts':{useRpc:()=>opts.reply},
  '../shared/contracts.ts':{getRpc:{}},
  '../shared/core/attention-list.ts':{attentionEntries},
  '../shared/core/backend-connection.ts':{createHostProbe,connectionExplanation},
  '../shared/core/freshness.ts':{createVerifiedPoll},
  '../shared/core/client-cache.ts':{readResource},
  './cache-scope.tsx':{partitionFor:()=>partition},
  './cached-resource.ts':cachedResource,
  '../shared/version.ts':{PLUGIN_VERSION:'0.13.0-test'},
 });
 const render=()=>rt.render(()=>(mod as any).useVerifiedRoom('h1',opts.roomId));
 return {rt,render,partition,connListeners,agentListeners,setConnStatus:(s:string)=>{connStatus=s;},swapPaseo:()=>{paseo=makePaseo();},get paseo(){return paseo;}};
}

test('F2-X1 宿主 context 对象换新（换肤）不判断线、不重发',async()=>{
 let calls=0;
 const env=mount({roomId:'r-x1',reply:async()=>{calls++;return wireReply(makeView('r-x1'));}});
 env.render();
 await flushHooks();
 let out=env.render();
 assert.equal(calls,1,'挂载时只取一次');
 assert.ok(out.view,'视图已出');
 env.swapPaseo();
 for(let i=0;i<4;i++)out=env.render();
 await flushHooks();
 assert.equal(calls,1,'context 换新不得触发重发');
 assert.ok(out.view,'视图保留');
 assert.equal(out.stale,false,'不得误报断线');
 // 换肤期间在途回包仍然有效
 let release:(v:any)=>void;
 env.swapPaseo();
 out=env.render();
 const pending=new Promise<any>(r=>{release=r;});
 const slow=mount({roomId:'r-x1b',reply:(input:any)=>{calls++;return pending;}});
 slow.render();await flushHooks();slow.render();
 slow.swapPaseo();slow.render();await flushHooks();
 release!(wireReply(makeView('r-x1b'),'rev2'));
 await flushHooks();
 const out2=slow.render();
 assert.ok(out2.view,'换新后在途回包仍被接受');
 slow.rt.dispose();env.rt.dispose();
});

test('F2-X1 真实重连判定 stale 且只重发一次',async()=>{
 const calls:any[]=[];
 const env=mount({roomId:'r-x2',reply:async input=>{calls.push(input);return wireReply(makeView('r-x2'),'rev'+calls.length);}});
 env.render();await flushHooks();
 assert.equal(calls.length,1);
 // 断线事件本身不递增 epoch；回到 connected 才是真重连
 env.connListeners.forEach(f=>f('disconnected'));
 env.connListeners.forEach(f=>f('connected'));
 await flushHooks();
 let out=env.render();
 assert.ok(calls.length>=2,'重连后触发一次重取');
 assert.ok(out.view);
 const after=calls.length;
 env.connListeners.forEach(f=>f('disconnected'));
 env.connListeners.forEach(f=>f('connecting'));
 env.connListeners.forEach(f=>f('connected'));
 await flushHooks();
 assert.ok(calls.length<=after+1,'一次重连只触发一次重发');
 env.rt.dispose();
});

test('F2-I8 核对模块构造失败时降级只读，不崩掉整个渲染',async()=>{
 let calls=0;
 const env=mount({roomId:'r-i8',reply:async()=>{calls++;return wireReply(makeView('r-i8'));}});
 // 让 poll 构造抛错，走 B1 式只读兜底
 const bad=clientModule('client/verified-room.ts',{
  react:env.rt.react,
  'react-native':{AppState:{addEventListener:()=>({remove(){}})}},
  '@getpaseo/plugin/client':{usePaseo:()=>env.paseo},
  '@tanstack/react-query':{useQueryClient:()=>({removeQueries(){}})},
  './rpc.ts':{useRpc:()=>async()=>{calls++;return wireReply(makeView('r-i8'));}},
  '../shared/contracts.ts':{getRpc:{}},
  '../shared/core/attention-list.ts':{attentionEntries},
  '../shared/core/backend-connection.ts':{createHostProbe,connectionExplanation},
  '../shared/core/freshness.ts':{createVerifiedPoll(){throw Error('手机求值器不支持');}},
  '../shared/core/client-cache.ts':{readResource},
  './cache-scope.tsx':{partitionFor:()=>env.partition},
  './cached-resource.ts':cachedResource,
  '../shared/version.ts':{PLUGIN_VERSION:'0.13.0-test'},
 });
 const out=env.rt.render(()=>(bad as any).useVerifiedRoom('h1','r-i8'));
 assert.equal(out.view,null);
 assert.equal(out.stale,true,'降级后必须只读');
 assert.equal(out.error,'核对模块不可用，请重新打开任务台；当前只读。');
 assert.equal(calls,0,'降级后不得发请求');
 env.rt.render(()=>(bad as any).useVerifiedRoom('h1','r-i8'));
 env.rt.dispose();
});

test('F2-X1 在途请求只保留一个：事件/刷新叠加不放大请求数',async()=>{
 let calls=0;const pending:(()=>void)[]=[];
 const env=mount({roomId:'r-x3',reply:async()=>{calls++;await new Promise<void>(r=>pending.push(r));return wireReply(makeView('r-x3'));}});
 env.render();await flushHooks();
 assert.equal(calls,1);
 env.agentListeners.forEach(f=>f({agent:{id:'a1'}}));
 env.agentListeners.forEach(f=>f({agent:{id:'other'}}));
 const out=env.render();out.refresh();
 await flushHooks();
 assert.equal(calls,1,'在途期间任何来源都不得叠加请求');
 pending.forEach(r=>r());
 await flushHooks();
 env.agentListeners.forEach(f=>f({agent:{id:'a1'}}));
 await flushHooks();
 assert.equal(calls,2,'请求落地后事件可再触发一次');
 env.rt.dispose();
});
