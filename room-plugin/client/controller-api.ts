import {useCachePartition,resourceKey} from './cache-scope.tsx';
import {copyJson,canonicalJson,requestFingerprint,type RetainedRequest} from '../shared/core/client-cache.ts';
import {controllerCreateResultRpc,controllerRequestRpc} from '../shared/contracts.ts';
import {useRpc} from './rpc.ts';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CapabilityTable } from '../shared/core/templates.ts';
import { AppState } from 'react-native';
import { controllerActRpc, controllerCreateRpc, controllerOptionsRpc } from '../shared/contracts.ts';
import type {ControllerRules} from '../shared/core/controller.ts';
import type {ProviderPolicyTable} from '../shared/core/provider-policy.ts';
import { newRequestId, isTimeout } from './api.ts';
import {decisionFeedback} from '../shared/core/decision-feedback.ts';

export type ControllerOption = { id: string; title: string; cwd: string; provider?: string; workspaceId?: string; updatedAt?: string; status?: string };
export function useControllerOptions() {
  const call = useRpc(controllerOptionsRpc),partition=useCachePartition();
  return useQuery({ queryKey:resourceKey(partition,'controller-options'), queryFn: async () => { const r = await call({}); return {availability:r.availability as unknown as ProviderPolicyTable,rulesDefaults:r.rulesDefaults as unknown as ControllerRules|null,capabilities:r.capabilities as unknown as CapabilityTable|null, workspaces: r.workspaces as unknown as ControllerOption[], agents: r.agents as unknown as ControllerOption[], error: r.error }; }, staleTime: 5000 });
}
export function useControllerCreate(){
 const call=useRpc(controllerCreateRpc),query=useRpc(controllerCreateResultRpc),client=useQueryClient(),partition=useCachePartition();
 return useCallback(async(spec:Parameters<typeof call>[0]['spec'])=>{
   const key='$controller-create';let request=partition.requests[key];
   try{if(request){const result=await query({requestId:request.id,fingerprint:request.fingerprint});if(result.status==='completed'){delete partition.requests[key];return result.reply as unknown as Awaited<ReturnType<typeof call>>;}if(result.status==='in-progress')return {ok:false,roomId:null,recordDir:null,error:'原建房请求仍在执行',code:'unconfirmed',duplicate:false};if(canonicalJson(request.payload)!==canonicalJson(spec))return {ok:false,roomId:null,recordDir:null,error:'上次建房尚未核实，请先沿用原参数核对',code:'unconfirmed',duplicate:false};}
     else{request={id:newRequestId(),roomId:'',action:'create',payload:copyJson(spec) as unknown as Record<string,unknown>,baseSeq:0,fingerprint:requestFingerprint('create',spec as unknown as Record<string,unknown>,0),phase:'sending'};partition.requests[key]=request;}
     const response=await call({requestId:request.id,spec:request.payload as unknown as Parameters<typeof call>[0]['spec']});if(response.code==='unconfirmed')request.phase='unconfirmed';else delete partition.requests[key];await client.invalidateQueries({queryKey:['discussion-room']});return response;
   }catch(error){if(request){request.phase='unconfirmed';request.error='建房结果未确认；原请求编号已保留';}return {ok:false,roomId:null,recordDir:null,error:request?.error??String(error),code:'unconfirmed',duplicate:false};}
 },[call,query,client,partition]);
}
export const REJECTION_MS=15000;
const listeners=new Map<string,Set<()=>void>>();
const recovering=new Set<string>();
// 0.18.1: every conversation card mounts this hook; one foreground event used to make each of them
// invalidate (and cancel-then-restart) every task-board query, multiplying server requests.
// One refresh per foreground burst, and in-flight fetches are reused instead of restarted.
let lastForegroundRefresh=0;
export function foregroundRefreshDue(now:number):boolean{if(now-lastForegroundRefresh<1000)return false;lastForegroundRefresh=now;return true;}
export function useControllerActions(roomId:string,seq?:number){
 const call=useRpc(controllerActRpc),query=useRpc(controllerRequestRpc),client=useQueryClient(),partition=useCachePartition(),key=JSON.stringify([partition.hostId,partition.version,roomId]);
 const [pendingActions,setPendingActions]=useState<ReadonlySet<string>>(new Set()),[error,setError]=useState<string|null>(null),[message,setMessage]=useState<string|null>(null),[,render]=useState(0),lastSeq=useRef<number|null>(null),errorRequest=useRef<string|null>(null);
 // F4-err: a rejected action's red text is a passing note: it goes when the room moves on
 // (a newer seq than the one the rejection saw) or after 15 s, whichever comes first, and can be closed.
 const [rejection,setRejection]=useState<{id:number;seq:number|null}|null>(null),rejections=useRef(0),seqNow=useRef<number|undefined>(seq);seqNow.current=seq;const rejectionNow=useRef<number|null>(null);rejectionNow.current=rejection?.id??null;
 const rejected=(at:number|null|undefined)=>setRejection({id:++rejections.current,seq:at??seqNow.current??null});
 const dismissError=useCallback(()=>{errorRequest.current=null;setError(null);setRejection(null);},[]);
 const pending=pendingActions.size>0;
 const changed=()=>listeners.get(key)?.forEach(f=>f());
 const refresh=useCallback(()=>Promise.all(['room:'+roomId,'list','binding'].map(resource=>client.invalidateQueries({queryKey:resourceKey(partition,resource)},{cancelRefetch:false}))),[client,partition,roomId]);
 useEffect(()=>{const notify=()=>render(n=>n+1),set=listeners.get(key)??new Set<()=>void>();listeners.set(key,set);set.add(notify);return()=>{set.delete(notify);if(!set.size)listeners.delete(key);};},[key]);
 useEffect(()=>{const sub=AppState.addEventListener('change',state=>{if(state==='active'&&foregroundRefreshDue(Date.now()))void refresh();});return()=>sub.remove();},[refresh]);
 function result(action:string,r:{ok:boolean;seq?:number|null;error?:string|null;code?:string|null;duplicate?:boolean;result?:Record<string,unknown>}){
   lastSeq.current=r.seq??null;if(!r.ok){errorRequest.current=null;setError(r.error??'操作失败');if(r.code!=='unconfirmed')rejected(r.seq);}const feedback=decisionFeedback(action,r.result);if(feedback)setMessage(feedback);else if(r.duplicate&&!['approve','reject','approve-batch'].includes(action))setMessage('已处理，按先点的算');return r.ok;
 }
 const retained=()=>Object.values(partition.requests).filter(r=>r.roomId===roomId);
 const actionKey=(action:string,payload:Record<string,unknown>)=>action+(typeof payload.line==='string'?':'+payload.line:'');
 async function send(request:RetainedRequest){
   request.phase='sending';setPendingActions(prev=>new Set(prev).add(actionKey(request.action,request.payload)));errorRequest.current=null;setError(null);setRejection(null);setMessage(null);changed();
   try{const r=await call({requestId:request.id,roomId,action:request.action as Parameters<typeof call>[0]['action'],payload:request.payload,baseSeq:request.baseSeq});if(r.code==='unconfirmed'){request.phase='unconfirmed';request.error=r.error??'结果未确认';}else delete partition.requests[request.id];const ok=result(request.action,r);if(r.code==='unconfirmed')errorRequest.current=request.id;return ok;}
   catch(e){request.phase='unconfirmed';request.error=(isTimeout(e)?'结果未确认':'连接中断')+'；原请求编号已保留';errorRequest.current=request.id;setError(request.error);return false;}
   finally{setPendingActions(prev=>{const next=new Set(prev);next.delete(actionKey(request.action,request.payload));return next;});changed();void refresh();}
 }
 const run=async(action:Parameters<typeof call>[0]['action'],payload:Record<string,unknown>,baseSeq:number)=>{
   const request:RetainedRequest={id:newRequestId(),roomId,action,payload:copyJson(payload),baseSeq,fingerprint:requestFingerprint(action,payload,baseSeq),phase:'sending'};partition.requests[request.id]=request;return send(request);
 };
 async function recoverOne(request:RetainedRequest,retry=false){
   const lock=key+':'+request.id;if(recovering.has(lock))return false;recovering.add(lock);
   try{const r=await query({roomId,requestId:request.id,fingerprint:request.fingerprint});
     if(r.status==='completed'){delete partition.requests[request.id];setError(null);changed();void refresh();return result(request.action,r.reply as unknown as Parameters<typeof result>[1]);}
     request.status=r.status;request.phase='unconfirmed';request.error=r.status==='in-progress'?'原请求仍在执行':r.status==='partial'?'原请求留下部分记录；可沿原编号继续核对':'后台尚无原请求记录';changed();
     if(retry&&r.status!=='in-progress')return send(request);return false;
   }catch(e){errorRequest.current=null;setError(e instanceof Error?e.message:String(e));rejected(null);return false;}
   finally{recovering.delete(lock);}
 }
 async function recover(retry=false){let ok=true;for(const request of retained())if(!await recoverOne(request,retry))ok=false;return ok;}
 const unconfirmed=retained().find(r=>r.phase==='unconfirmed')??null;
 // Unconfirmed requests never lock the room: they are polled with backoff until
 // the durable result arrives, then cleared automatically.
 useEffect(()=>{
   if(!unconfirmed)return;
   let stop=false,attempt=0,timer:ReturnType<typeof setTimeout>|undefined;
   const tick=async()=>{if(stop)return;for(const r of retained().filter(r=>r.phase==='unconfirmed'))await recoverOne(r);attempt++;if(!stop&&retained().some(r=>r.phase==='unconfirmed'))timer=setTimeout(tick,Math.min(2000*Math.pow(1.6,attempt),15000));};
   timer=setTimeout(tick,1200);
   return()=>{stop=true;if(timer)clearTimeout(timer);};
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[roomId,partition,unconfirmed?.id]);
 useEffect(()=>{
   if(!rejection)return;
   const id=rejection.id,timer:any=setTimeout(()=>{if(rejectionNow.current===id)dismissError();},REJECTION_MS);timer?.unref?.();
   return()=>clearTimeout(timer);
 },[rejection?.id]);
 useEffect(()=>{if(rejection&&seq!==undefined&&rejection.seq!==null&&seq>rejection.seq)dismissError();},[seq,rejection?.id,dismissError]);
 // F4-I2: an "unconfirmed" error belongs to its request. Once any panel or card on this
 // device has confirmed that request (it left the retained set), the red text goes too.
 const shownError=errorRequest.current&&!partition.requests[errorRequest.current]?null:error;
 return {run,pending,pendingActions,error:shownError,dismissError,message,refresh,unconfirmed,requests:retained(),isWritable:()=>true,recover,lastSeq:()=>lastSeq.current};
}
