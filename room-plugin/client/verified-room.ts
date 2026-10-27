import {attentionEntries} from '../shared/core/attention-list.ts';
import {usePaseo} from '@getpaseo/plugin/client';
import {createHostProbe,connectionExplanation} from '../shared/core/backend-connection.ts';
import {useRpc} from './rpc.ts';

import {useEffect,useState} from 'react';
import {AppState} from 'react-native';
import {getRpc} from '../shared/contracts.ts';
import type {ControllerView} from '../shared/core/controller-view.ts';
import {createVerifiedPoll,type VerifiedPoll} from '../shared/core/freshness.ts';
import {partitionFor} from './cache-scope.tsx';
import {readResource} from '../shared/core/client-cache.ts';
import {fetchRoomResource,evictQueryRoom} from './cached-resource.ts';
import {useQueryClient} from '@tanstack/react-query';
import {PLUGIN_VERSION} from '../shared/version.ts';

const now=()=>globalThis.performance?.now?.()??Date.now();
/** The host context object may be rebuilt on theme/config swaps while the socket underneath stays
 *  the same. Connection identity therefore comes from the client's own connection state (when the
 *  host exposes it), never from object identity. */
type ConnectionApi={getConnectionState?:()=>{status?:string}|string|null;subscribeConnectionStatus?:(fn:(status:string)=>void)=>unknown;agents?:{subscribe?:(fn:(update:{agent?:{id?:string|null}|null;agentId?:string|null})=>void)=>unknown}};
type Slot={host:ReturnType<typeof createHostProbe>;poll:VerifiedPoll<ControllerView>;listeners:Set<()=>void>;timer:ReturnType<typeof setInterval>|null;ticks:number;failure:string|null;connectionSeen?:boolean;active:boolean;foreground:boolean;epoch:number;fetch:()=>Promise<ControllerView>;paseo:ConnectionApi|null;connStatus:string|null;lastFetch:number;agentIds:Set<string>};
const slots=new Map<string,Slot>();
const slotKey=(hostId:string,roomId:string|null)=>JSON.stringify([hostId,PLUGIN_VERSION,roomId]);
export function controllerStateFor(hostId:string,roomId:string){const view=slots.get(slotKey(hostId,roomId))?.poll.data;return {observed:!!view,warning:!!view?.controllerBanner,popoverCount:view?attentionEntries(view).length:null};}
export function roomAttentionFor(hostId:string,roomId:string){const data=slots.get(slotKey(hostId,roomId))?.poll.data;return data?.waitingCount??data?.attentionCount??null;}
export function connectionStateFor(hostId:string,roomId:string){const slot=slots.get(slotKey(hostId,roomId)),partition=partitionFor(hostId);const message=slot?connectionExplanation(slot.poll.failures,slot.host.status):null;if(message)partition.connectionSeen[roomId]=true;return {message,seen:!!partition.connectionSeen[roomId]};}
function connStatusOf(paseo:ConnectionApi|null){try{const raw=paseo?.getConnectionState?.();return typeof raw==='string'?raw:raw?.status??null;}catch{return null;}}
function collectAgentIds(view:ControllerView){return new Set([view.controller?.agentId,...view.lines.flatMap(l=>l.rounds.map(r=>r.agentId))].filter((id):id is string=>typeof id==='string'&&!!id));}
/** A real reconnect: observed state left `connected` and came back. Theme swaps never reach here. */
function onConnectionStatus(slot:Slot,raw:unknown){
 // The Paseo client hands listeners its state object ({status}), not a bare string.
 const status=typeof raw==='string'?raw:(raw as {status?:unknown}|null)?.status;
 if(typeof status!=='string'||!status){return;}
 const previous=slot.connStatus;slot.connStatus=status;
 if(previous!==null&&previous!=='connected'&&status==='connected'&&slot.active){slot.epoch++;slot.poll.suspend();if(slot.foreground){slot.lastFetch=now();void slot.poll.refresh();}}
}
/** F3-X1: release after the current commit, so a remount that re-attaches in the same commit keeps the
 *  slot (and its verified freshness, no banner flash). The map entry is deleted only while it is still
 *  this slot: deleting by key alone used to drop the slot a re-rendered sibling had just created, which
 *  looped into a fresh unverified slot per reply and a room.get storm. */
function releaseSlot(key:string,slot:Slot){
 setTimeout(()=>{if(slot.listeners.size)return;if(slot.timer)clearInterval(slot.timer);slot.timer=null;slot.active=false;slot.poll.freshness.suspend();if(slots.get(key)===slot)slots.delete(key);},0);
}
export function useVerifiedRoom(hostId:string,roomId:string|null){
 const paseo=usePaseo(),call=useRpc(getRpc),client=useQueryClient(),partition=partitionFor(hostId),[,render]=useState(0),key=slotKey(hostId,roomId);
 let slot=roomId?slots.get(key):undefined;
 if(roomId&&!slot){const listeners=new Set<()=>void>();
  // Mobile fallback (B1): a broken slot must degrade to read-only, never crash the page.
  try{const created={} as Slot;Object.assign(created,{host:createHostProbe(()=>paseo.workspaces.list(),now,()=>listeners.forEach(f=>f())),listeners,timer:null,ticks:0,failure:null,active:true,foreground:AppState.currentState!=='background'&&AppState.currentState!=='inactive'&&(globalThis as any).document?.visibilityState!=='hidden',epoch:0,paseo:paseo as ConnectionApi,connStatus:null,lastFetch:0,agentIds:new Set<string>()});created.poll=createVerifiedPoll(()=>created.fetch(),now,()=>listeners.forEach(f=>f()),undefined,()=>created.foreground);const cached=readResource<{view:ControllerView|null}>(partition,'room:'+roomId);if(cached?.data.view?.kind==='controller'&&cached.data.view.roomId===roomId)created.poll.data=cached.data.view;slot=created;}
  catch{slot={host:{status:'unknown' as const,tick(){},refresh:()=>Promise.resolve()},listeners,timer:null,ticks:0,failure:'核对模块不可用，请重新打开任务台；当前只读。',active:false,foreground:false,epoch:0,paseo:null,connStatus:null,lastFetch:Number.MAX_SAFE_INTEGER,agentIds:new Set<string>(),fetch:()=>Promise.reject(Error('核对模块不可用')),poll:{data:null,error:null,failures:0,freshness:{verify(){},suspend(){},get:()=>({age:Infinity,stale:true,label:'尚未核对上'})},suspend(){},tick(){},refresh:()=>Promise.resolve()} as unknown as VerifiedPoll<ControllerView>};}
  slots.set(key,slot);}
 if(slot&&roomId){slot.paseo=paseo as ConnectionApi;const current=slot;current.fetch=async()=>{const epoch=current.epoch;let r:Awaited<ReturnType<typeof fetchRoomResource>>|undefined;for(let attempt=0;attempt<2;attempt++){try{r=await fetchRoomResource(partition,roomId,async input=>{const reply=await call(input);if(!current.active||current.epoch!==epoch)throw Error('旧连接回包已失效');return reply;},id=>evictQueryRoom(client,partition,id));break;}catch(error){if(attempt===1||!current.active||current.epoch!==epoch)throw error;await new Promise(resolve=>setTimeout(resolve,500));}}if(r?.view?.kind!=='controller')throw Error('总控房间不可用');current.agentIds=collectAgentIds(r.view as unknown as ControllerView);return r.view as unknown as ControllerView;};}
 useEffect(()=>{if(!slot)return;const notify=()=>render(n=>n+1);
   // F3-X1: a host remount (system theme swap) renders the new surfaces against the old slot before the
   // old surfaces' cleanups run. Adopt that slot again if those cleanups already released it; if another
   // slot owns the key by now, re-render onto it instead of keeping an orphan alive.
   const owner=slots.get(key);
   if(owner&&owner!==slot){notify();return;}
   if(!owner)slots.set(key,slot);
   if(!slot.failure)slot.active=true;
   slot.listeners.add(notify);
   const subscribe=slot.paseo?.subscribeConnectionStatus;let connOff:unknown;try{if(typeof subscribe==='function')connOff=subscribe.call(slot.paseo,(status:unknown)=>onConnectionStatus(slot,status));}catch{connOff=null;}
   if(!slot.timer&&!slot.failure){if(slot.foreground)void slot.poll.refresh();slot.lastFetch=now();slot.timer=setInterval(()=>{const s=slot!;if(!s.active||!s.foreground)return;s.poll.tick();s.host.tick();onConnectionStatus(s,connStatusOf(s.paseo));const delay=Math.min(2000*Math.pow(2,Math.min(s.poll.failures,4)),30000);if(now()-s.lastFetch>=delay){s.lastFetch=now();void s.poll.refresh();if(s.poll.failures>=2)void s.host.refresh();}},1000);}
   const foreground=(active:boolean)=>{if(slot!.foreground===active)return;slot!.foreground=active;slot!.epoch++;slot!.poll.suspend();slot!.poll.tick();if(active){slot!.lastFetch=now();void slot!.poll.refresh().then(()=>slot!.active&&slot!.foreground&&slot!.poll.freshness.get(now()).stale?slot!.poll.refresh():undefined);}};
   let sub:{remove():void}|undefined;try{sub=AppState.addEventListener('change',state=>foreground(state==='active'));}catch{slot.failure='核对模块不可用，请重新打开任务台；当前只读。';slot.poll.freshness.suspend();notify();}
   const doc=(globalThis as any).document;const visible=()=>foreground(doc?.visibilityState==='visible');const win=(globalThis as any).window,focus=()=>foreground(true);doc?.addEventListener?.('visibilitychange',visible);win?.addEventListener?.('focus',focus);
   return ()=>{sub?.remove();doc?.removeEventListener?.('visibilitychange',visible);win?.removeEventListener?.('focus',focus);try{typeof connOff==='function'?connOff():(connOff as {remove?:()=>void}|null)?.remove?.();}catch{}slot!.listeners.delete(notify);if(!slot!.listeners.size)releaseSlot(key,slot!);};
 },[slot,key]);
 useEffect(()=>{if(!slot)return;const subscribe=(slot.paseo as ConnectionApi|null)?.agents?.subscribe;if(typeof subscribe!=='function')return;let off:unknown;try{off=subscribe(u=>{const id=u?.agent?.id??u?.agentId;if(id&&slot.agentIds.has(id)&&slot.active&&slot.foreground){slot.lastFetch=now();void slot.poll.refresh();}});}catch{return;}
  return()=>{try{typeof off==='function'?off():(off as {remove?:()=>void}|null)?.remove?.();}catch{}};
 },[slot,paseo]);
 const freshness=slot?.poll.freshness.get(now())??{age:Infinity,stale:true,label:'尚未核对上'};
 const connection=roomId?connectionStateFor(hostId,roomId):{message:null,seen:false};
 const cached=roomId?readResource(partition,'room:'+roomId):null,label=freshness.stale&&!Number.isFinite(freshness.age)&&cached?Math.max(0,Math.floor((Date.now()-cached.updatedAt)/1000))+' 秒前 · 正在刷新':freshness.label;
 // 0.16.1: callers saving rules need the refresh result because polling absorbs fetch errors.
 const refresh=async()=>{await slot?.poll.refresh();return {error:slot?.failure??slot?.poll.error??(!slot?.poll.data?'总控房间不可用':null)};};
 return {connectionSeen:connection.seen,connectionMessage:connection.message,view:slot?.poll.data??null,error:slot?.failure??slot?.poll.error??null,...freshness,label:slot?.poll.slow&&!slot.poll.error?'后台响应较慢，正在核对…':label,stale:!!slot?.failure||!!slot?.poll.error||freshness.stale,refresh,isFresh:()=>!!slot&&!slot.failure&&!slot.poll.error&&!slot.poll.freshness.get(now()).stale};
}
