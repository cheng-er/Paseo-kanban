import {attentionEntries} from '../shared/core/attention-list.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {clientModule,flushHooks} from './helpers/hook-runtime.ts';
import {cachePartition,readResource,putResource} from '../shared/core/client-cache.ts';
import {acceptRoomReply} from '../shared/core/cached-view.ts';
import {createHostProbe,connectionExplanation} from '../shared/core/backend-connection.ts';
import {createVerifiedPoll} from '../shared/core/freshness.ts';

// F3-X1: the real path seen on the desktop web host. Switching the system colour scheme makes the host
// remount every plugin surface (panel + timeline cards). React renders the new tree first (it finds the
// old slot still in the map), then runs all old cleanups, then all new effects. The old cleanups used to
// delete the slot by key, so the remounted components kept an orphan slot; their next notify rendered a
// brand-new slot, whose effect the previous slot's cleanup deleted again -> a new unverified slot per
// round trip ("0 秒前 · 正在刷新", banner forever, ~100 room.get/s).
//
// This runtime keeps React's ordering: batch render of dirty components, then every passive cleanup,
// then every passive mount effect; a setState marks the component dirty for the next batch.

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
function makeView(roomId:string){return {kind:'controller',roomId,baseSeq:1,controller:{agentId:'c1'},lines:[],notices:[],pending:[],attention:[],attentionCount:0};}
function wireReply(view:Record<string,unknown>){return {view,error:null,worker:'w',resource:(view as any).roomId,workerInstance:'inst1',viewRevision:'rev1',verifiedAt:Date.now(),unchanged:false};}

type Comp={id:number;state:any[];effects:any[];fn:()=>any;out:any;dirty:boolean;alive:boolean};
function reactTree(){
 let current:Comp|null=null,cursor=0,next=0,pendingEffects:{comp:Comp;i:number;fn:()=>any;deps:any[]}[]=[];
 const comps=new Set<Comp>();
 const react={
  useState(initial:any){const c=current!,i=cursor++;if(!(i in c.state))c.state[i]=typeof initial==='function'?initial():initial;return [c.state[i],(v:any)=>{if(!c.alive)return;c.state[i]=typeof v==='function'?v(c.state[i]):v;c.dirty=true;}];},
  useRef(initial:any){const c=current!,i=cursor++;return c.state[i]??=( {current:initial} );},
  useCallback(fn:any){cursor++;return fn;},
  useEffect(fn:()=>any,deps:any[]=[]){const c=current!,i=cursor++,prev=c.effects[i];if(!prev||deps.length!==prev.deps.length||deps.some((v,j)=>v!==prev.deps[j]))pendingEffects.push({comp:c,i,fn,deps});},
 };
 const renderOne=(c:Comp)=>{current=c;cursor=0;c.out=c.fn();c.dirty=false;current=null;};
 /** One React commit: render `mount` (new) and dirty components, then all cleanups, then all mounts. */
 const commit=(mount:Comp[]=[],unmount:Comp[]=[])=>{
  for(const c of mount){comps.add(c);renderOne(c);}
  for(const c of comps)if(c.dirty&&c.alive&&!mount.includes(c)&&!unmount.includes(c))renderOne(c);
  const effects=pendingEffects.splice(0);
  for(const c of unmount){c.alive=false;comps.delete(c);for(const e of c.effects)e?.cleanup?.();}
  for(const e of effects)if(e.comp.alive)e.comp.effects[e.i]?.cleanup?.();
  for(const e of effects)if(e.comp.alive)e.comp.effects[e.i]={deps:e.deps,cleanup:e.fn()};
 };
 return {react,
  make:(fn:()=>any):Comp=>({id:next++,state:[],effects:[],fn,out:null,dirty:false,alive:true}),
  commit,
  /** Re-render dirty components (as React would after setState) until quiet or `max` commits. */
  async settle(max=40){let n=0;for(;n<max;n++){await flushHooks();if(![...comps].some(c=>c.dirty))break;commit();}return n;},
  dispose(){for(const c of comps){c.alive=false;for(const e of c.effects)e?.cleanup?.();}comps.clear();},
 };
}

function setup(roomId:string,reply:()=>Promise<any>){
 const tree=reactTree(),partition=cachePartition({partitions:{}},'h1','0.13.0-test');
 let paseo:any={workspaces:{list:async()=>[]},agents:{subscribe:()=>()=>{}}};
 const mod:any=clientModule('client/verified-room.ts',{
  react:tree.react,
  'react-native':{AppState:{addEventListener:()=>({remove(){}})}},
  '@getpaseo/plugin/client':{usePaseo:()=>paseo},
  '@tanstack/react-query':{useQueryClient:()=>({removeQueries(){}})},
  './rpc.ts':{useRpc:()=>reply},
  '../shared/contracts.ts':{getRpc:{}},
  '../shared/core/attention-list.ts':{attentionEntries},
  '../shared/core/backend-connection.ts':{createHostProbe,connectionExplanation},
  '../shared/core/freshness.ts':{createVerifiedPoll},
  '../shared/core/client-cache.ts':{readResource},
  './cache-scope.tsx':{partitionFor:()=>partition},
  './cached-resource.ts':cachedResource,
  '../shared/version.ts':{PLUGIN_VERSION:'0.13.0-test'},
 });
 const surface=()=>tree.make(()=>mod.useVerifiedRoom('h1',roomId));
 return {tree,surface,swapContext(){paseo={...paseo};},mod};
}

test('F3-X1 宿主整体重挂（切深浅色）：沿用同一 slot、不形成重建循环、不请求风暴、10 秒内恢复',async()=>{
 let calls=0,inFlight=0,maxInFlight=0;
 const env=setup('r-f3',async()=>{calls++;inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);await Promise.resolve();inFlight--;return wireReply(makeView('r-f3'));});
 // Panel + one timeline card share the slot, as on the real page.
 let panel=env.surface(),card=env.surface();
 env.tree.commit([panel,card]);
 await env.tree.settle();
 assert.equal(calls,1,'首挂只取一次');
 assert.equal(panel.out.stale,false);
 env.tree.commit();
 assert.equal(panel.out.stale,false,'首挂后已核对');
 // Theme swap: host rebuilds context and remounts both surfaces in one commit.
 for(let round=0;round<3;round++){
  env.swapContext();
  const panel2=env.surface(),card2=env.surface();
  env.tree.commit([panel2,card2],[panel,card]);
  panel=panel2;card=card2;
  const commits=await env.tree.settle(40);
  assert.ok(commits<40,`第 ${round+1} 次重挂后渲染必须收敛（实际 ${commits} 轮仍在重建）`);
  env.tree.commit([],[]);
  const callsAfter:number=calls;
  await env.tree.settle(40);
  assert.equal(calls,callsAfter,'收敛后不得继续发请求');
  assert.equal(panel.out.stale,false,`第 ${round+1} 次重挂后不得一直判 stale`);
  assert.equal(card.out.stale,false);
  assert.equal(panel.out.label,'刚刚核对过');
 }
 assert.ok(calls<=1+3,`三次重挂最多各补一次请求（实际 ${calls} 次）`);
 assert.ok(maxInFlight<=1,'同一 slot 同时最多一个在途请求');
 env.tree.dispose();
});

test('F3-X1 卸载旧组件不得删掉别人刚建的 slot（按身份删除）',async()=>{
 let calls=0;
 const env=setup('r-f3b',async()=>{calls++;return wireReply(makeView('r-f3b'));});
 const a=env.surface(),b=env.surface();
 env.tree.commit([a,b]);
 await env.tree.settle();
 assert.equal(env.mod.controllerStateFor('h1','r-f3b').observed,true);
 // Remount only one of the two surfaces (e.g. a card re-keyed by the host).
 const a2=env.surface();
 env.tree.commit([a2],[a]);
 await env.tree.settle(40);
 assert.equal(env.mod.controllerStateFor('h1','r-f3b').observed,true,'仍挂着的组件的 slot 必须留在表里');
 const before=calls;
 await env.tree.settle(40);
 assert.equal(calls,before,'不得出现重建循环');
 assert.equal(a2.out.stale,false);
 env.tree.dispose();
});

test('F3-X1 全部卸载后才真正释放 slot',async()=>{
 const env=setup('r-f3c',async()=>wireReply(makeView('r-f3c')));
 const a=env.surface();
 env.tree.commit([a]);
 await env.tree.settle();
 assert.equal(env.mod.controllerStateFor('h1','r-f3c').observed,true);
 env.tree.commit([],[a]);
 await new Promise(r=>setTimeout(r,5));
 assert.equal(env.mod.controllerStateFor('h1','r-f3c').observed,false,'没有组件挂着时 slot 被释放');
 env.tree.dispose();
});
