import {requestResultRpc} from '../shared/contracts.ts';
import {copyJson,requestFingerprint,canonicalJson,type RetainedRequest} from '../shared/core/client-cache.ts';
import {useCachePartition,resourceKey} from './cache-scope.tsx';
import {putResource,readResource} from '../shared/core/client-cache.ts';
import {fetchRoomResource,evictQueryRoom} from './cached-resource.ts';
import {useRpc} from './rpc.ts';
// A new write gets a requestId; an unconfirmed write retains its original ID and
// parameters. Read-only result lookup precedes any explicit retry.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import {AppState} from 'react-native';
import { actRpc, archiveRpc, catalogRpc, createRpc, draftClearRpc, draftGetRpc, draftPutRpc, exportRpc, getRpc, listRpc, modelsRpc, packageRpc, previewRpc, reopenRpc } from '../shared/contracts.ts';
import type { PreviewGroup } from '../shared/core/context.ts';
import type { DispatchContext } from '../shared/core/record.ts';
import type { LegacyView, RoomSummary, TalkView } from '../shared/core/view.ts';
import type { ModelListView } from '../shared/core/models.ts';
import type { CapabilityTable } from '../shared/core/templates.ts';
import type { ControllerView } from '../shared/core/controller-view.ts';

export type RoomView = TalkView | LegacyView | ControllerView;

export interface CatalogView {
  templates: Record<string, { ok: boolean; error?: string; name?: string; minParticipants?: number; maxParticipants?: number }>;
  capabilities: CapabilityTable | null;
  capabilitiesError: string | null;
  defaults: { guards: Record<string, number>; context: Record<string, number | boolean>; recordDirTemplate: string; dataHome: string; timezone: string; ui: { roomPollMs: number; listPollMs: number; sidebarPollMs: number; displayChars: number }; rpcDelayMs: number };
  /** 0.8 (R206): remembered host choices — the finish form defaults its sessions question to this. */
  prefs: { finishSessions: 'archive' | 'keep' };
}

export type PreviewPackage =
  | { participantId: string; label: string; kind: 'package'; text: string; chars: number; groups: PreviewGroup[]; context: DispatchContext }
  | { participantId: string; label: string; kind: 'needs_summary'; boundary: number; recentChars: number }
  | { participantId: string; label: string; kind: 'over_budget'; reason: string; chars: number; limit: number }
  // R119: a task preview — the executor's rendered package in full, or a note that it is built later.
  | { participantId: string; label: string; kind: 'task_package'; text: string; chars: number; context: DispatchContext }
  | { kind: 'task_later'; label: string; text: string };

export interface SentPackage { participantId: string; label: string; messageId: string; kind: string; phase: string; text: string; context: DispatchContext | null }

export function newRequestId(): string {
  const rand = () => Math.random().toString(16).slice(2, 10);
  return `ui-${Date.now().toString(16)}-${rand()}${rand()}`;
}

export function isTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timed out|timeout|超时/i.test(message);
}

export function useCatalog() {
  const call = useRpc(catalogRpc), partition=useCachePartition(),cached=readResource<CatalogView>(partition,'catalog');
  return useQuery({ queryKey:resourceKey(partition,'catalog'),gcTime:Infinity,retry:1,retryDelay:500,refetchOnMount:'always',initialData:cached?.data,initialDataUpdatedAt:cached?.updatedAt,queryFn:async()=>{const data=await call({}) as unknown as CatalogView;putResource(partition,'catalog',{data,updatedAt:Date.now(),worker:null,revision:null});return data;},staleTime:60000 });
}

/** R210: the provider's live model list for the config sheet. The RPC fetches fresh every call;
 *  a short staleTime keeps a reopened sheet from re-fetching while never going truly stale. */
export function useModels(provider: string | null, enabled = true) {
  const call = useRpc(modelsRpc),partition=useCachePartition();
  return useQuery({
    queryKey:[...resourceKey(partition,'models'),provider], enabled: enabled && Boolean(provider), staleTime: 30_000, retry: 1,
    queryFn: async () => (await call({ provider: provider! })) as unknown as ModelListView,
  });
}

export function useRoomList(pollMs = 10_000) {
  const call = useRpc(listRpc),partition=useCachePartition(),cached=readResource<{rooms:RoomSummary[];loadErrors:{roomId:string;error:string}[];worker:string;templateErrors:Record<string,string>;archiveError:string|null}>(partition,'list');
  return useQuery({queryKey:resourceKey(partition,'list'),refetchInterval:pollMs,gcTime:Infinity,retry:1,retryDelay:500,refetchOnMount:'always',initialData:cached?.data,initialDataUpdatedAt:cached?.updatedAt,
    queryFn:async()=>{const r=await call({}),data={rooms:r.rooms as unknown as RoomSummary[],loadErrors:r.loadErrors as {roomId:string;error:string}[],worker:r.worker,templateErrors:r.templateErrors,archiveError:r.archiveError};putResource(partition,'list',{data,updatedAt:Date.now(),worker:null,revision:null});return data;}});
}

export function useArchiveRoom() {
  const call = useRpc(archiveRpc);
  const client = useQueryClient();
  return useCallback(async (roomId: string, archived: boolean) => {
    const r = await call({ roomId, archived });
    await client.invalidateQueries({ queryKey: ['discussion-room'] });
    return r;
  }, [call, client]);
}

export function useReopenRoom() {
 const writer=useRetainedLegacyWrite(),client=useQueryClient();
 return useCallback(async(roomId:string,note:string)=>{const reply=await writer.reopen(roomId,note);await client.invalidateQueries({queryKey:['discussion-room']});return reply;},[writer,client]);
}

export function useRoomView(roomId:string,pollMs=2000){
 const call=useRpc(getRpc),partition=useCachePartition(),client=useQueryClient(),cached=readResource<{view:RoomView|null;error:string|null;worker:string}>(partition,'room:'+roomId),trust=useRef({call,at:0});
 if(trust.current.call!==call)trust.current={call,at:0};
 const query=useQuery({queryKey:resourceKey(partition,'room:'+roomId),refetchInterval:pollMs,refetchOnReconnect:'always',refetchOnWindowFocus:'always',refetchOnMount:'always',gcTime:Infinity,retry:1,retryDelay:500,initialData:cached?.data,initialDataUpdatedAt:cached?.updatedAt,
   queryFn:async()=>{const current=trust.current,reply=await fetchRoomResource(partition,roomId,async input=>{const response=await call(input);if(trust.current!==current)throw Error('旧连接回包已失效');return response;},id=>evictQueryRoom(client,partition,id));current.at=Date.now();return reply as unknown as {view:RoomView|null;error:string|null;worker:string};}});
 useEffect(()=>{const invalidate=(active:boolean)=>{trust.current={call,at:0};if(active)void client.invalidateQueries({queryKey:resourceKey(partition,'room:'+roomId)},{cancelRefetch:false});};const sub=AppState.addEventListener('change',state=>invalidate(state==='active')),doc=(globalThis as any).document,win=(globalThis as any).window,visible=()=>invalidate(doc?.visibilityState==='visible'),focus=()=>invalidate(true);doc?.addEventListener?.('visibilitychange',visible);win?.addEventListener?.('focus',focus);return()=>{sub.remove();doc?.removeEventListener?.('visibilitychange',visible);win?.removeEventListener?.('focus',focus);trust.current={call,at:0};};},[roomId,partition,call,client]);
 return {...query,isVerified:()=>trust.current.at>0&&!query.error&&Date.now()-trust.current.at<=30000};
}

export type ActOutcome = { ok: true } | { ok: false; error: string; code: string | null } | { ok: 'unconfirmed' };

export function useRetainedLegacyWrite(){
  const call=useRpc(actRpc),reopenCall=useRpc(reopenRpc),query=useRpc(requestResultRpc),partition=useCachePartition();
  async function recover(roomId:string,retry=false){const retained=partition.requests[roomId];if(!retained)return {ok:true,seq:null,error:null,code:null,duplicate:false};
    const result=await query({roomId,requestId:retained.id,fingerprint:retained.fingerprint});
    if(result.status==='completed'){delete partition.requests[roomId];return result.reply as unknown as Awaited<ReturnType<typeof call>>;}
    retained.status=result.status;retained.phase='unconfirmed';retained.error=result.status==='in-progress'?'原请求仍在执行':'原请求尚无确定结果';
    if(!retry||result.status==='in-progress')return {ok:false,seq:null,error:retained.error,code:'unconfirmed',duplicate:false};
    return send(retained);
  }
  async function send(retained:RetainedRequest){retained.phase='sending';try{const response=retained.action==='reopen'?await reopenCall(retained.input as unknown as Parameters<typeof reopenCall>[0]):await call(retained.input as unknown as Parameters<typeof call>[0]);if(response.code==='unconfirmed'){retained.phase='unconfirmed';retained.error=response.error??'结果未确认';}else delete partition.requests[retained.roomId];return response;}catch(error){retained.phase='unconfirmed';retained.error='结果未确认；原请求编号已保留';return {ok:false,seq:null,error:retained.error,code:'unconfirmed',duplicate:false};}}
  const write=async(input:Parameters<typeof call>[0])=>{const retained=partition.requests[input.roomId];if(retained)return recover(input.roomId,true);const request:RetainedRequest={id:input.requestId,roomId:input.roomId,action:input.action,payload:copyJson(input.payload??{}),baseSeq:input.baseSeq??0,input:copyJson(input),fingerprint:requestFingerprint(input.action,input.payload??{},input.baseSeq??null,{draftVersion:input.draftVersion}),phase:'sending'};partition.requests[input.roomId]=request;return send(request);};
  const reopen=async(roomId:string,note:string)=>{if(partition.requests[roomId])return recover(roomId,true);const request:RetainedRequest={id:newRequestId(),roomId,action:'reopen',payload:{note},baseSeq:0,fingerprint:requestFingerprint('reopen',{note},null),phase:'sending'};request.input={requestId:request.id,roomId,note};partition.requests[roomId]=request;return send(request);};
  return {write,recover,reopen};
}
export function useRoomActions(roomId:string){
 const writer=useRetainedLegacyWrite(),client=useQueryClient(),partition=useCachePartition(),[pending,setPending]=useState<string|null>(null),[,render]=useState(0);
 const refresh=useCallback(()=>client.invalidateQueries({queryKey:['discussion-room']}),[client]);
 const run=async(action:string,payload:Record<string,unknown>,baseSeq:number|null,label:string,draftVersion?:number):Promise<ActOutcome>=>{
   if(partition.requests[roomId])return {ok:false,error:'原请求尚未核实，请先查询结果',code:'unconfirmed'};setPending(action);
   try{const r=await writer.write({requestId:newRequestId(),roomId,action,payload,baseSeq,draftVersion});return r.code==='unconfirmed'?{ok:'unconfirmed'}:r.ok?{ok:true}:{ok:false,error:r.error??'操作失败',code:r.code};}finally{setPending(null);render(n=>n+1);await refresh();}
 };
 const recover=async(retry=false)=>{const r=await writer.recover(roomId,retry);render(n=>n+1);await refresh();return r.ok;};
 const retained=partition.requests[roomId]??null;
 return {run,pending,retained,unconfirmed:retained?.phase==='unconfirmed'?retained.error??retained.action:null,recover,refresh};
}

export function useCreateRoom(){
 const call=useRpc(createRpc),query=useRpc(requestResultRpc),client=useQueryClient(),partition=useCachePartition();
 return useCallback(async(spec:Parameters<typeof call>[0]['spec'],draftVersion?:number)=>{
   const key='$legacy-create';let request=partition.requests[key];
   try{if(request){const result=await query({requestId:request.id,fingerprint:request.fingerprint});if(result.status==='completed'){delete partition.requests[key];return result.reply as unknown as Awaited<ReturnType<typeof call>>;}if(result.status==='in-progress')return {ok:false,roomId:null,recordDir:null,error:'原建房请求仍在执行',code:'unconfirmed',duplicate:false};if(canonicalJson(request.payload)!==canonicalJson(spec))return {ok:false,roomId:null,recordDir:null,error:'上次建房尚未核实，请先沿用原参数核对',code:'unconfirmed',duplicate:false};}
     else{request={id:newRequestId(),roomId:'',action:'create',payload:copyJson(spec) as unknown as Record<string,unknown>,baseSeq:0,fingerprint:requestFingerprint('create',spec as unknown as Record<string,unknown>,0,{draftVersion}),phase:'sending',input:{draftVersion}};partition.requests[key]=request;}
     const response=await call({requestId:request.id,spec:request.payload as unknown as Parameters<typeof call>[0]['spec'],draftVersion:request.input?.draftVersion as number|undefined});if(response.code==='unconfirmed')request.phase='unconfirmed';else delete partition.requests[key];await client.invalidateQueries({queryKey:['discussion-room']});return response;
   }catch(error){if(request){request.phase='unconfirmed';request.error='建房结果未确认；原请求编号已保留';}return {ok:false,roomId:null,recordDir:null,error:request?.error??String(error),code:'unconfirmed',duplicate:false};}
 },[call,query,client,partition]);
}

export function useExport() {
  const call = useRpc(exportRpc);
  return useCallback((roomId: string) => call({ roomId }), [call]);
}

export interface TaskPreviewInput {
  text: string;
  executor: { provider: string; model: string | null; mode: string | null };
  new_session: boolean;
  writer: string | null;
  verifier: string | null;
  verifier_session?: 'fresh' | 'participant';
  quote_seqs?: number[];
}

/** R12: what each recipient would receive now; nothing is written. R119: or a task dispatch's packages. */
/** 0.9 (R252): the same payload the composer sends — explicit recipients, 补齐 / 只问这一句, 问问另一家. */
export interface AskPreviewInput { to: string[]; text: string; mode: 'auto' | 'quote' | 'none'; quote_seqs: number[]; mentions: string[]; fill?: 'fill' | 'blind'; consult?: boolean }

export function usePreview(roomId: string) {
  const call = useRpc(previewRpc);
  return useCallback(async (input: AskPreviewInput | TaskPreviewInput) => {
    const task = 'executor' in input;
    const r = await call(task ? { kind: 'task', roomId, ...(input as TaskPreviewInput) } : { kind: 'ask', roomId, ...(input as AskPreviewInput) });
    return { ok: r.ok, error: r.error, packages: r.packages as unknown as PreviewPackage[] };
  }, [call, roomId]);
}

/** R12: what a sent question actually carried, read from the record. */
export function usePackages(roomId: string) {
  const call = useRpc(packageRpc);
  return useCallback(async (batchId: string) => {
    const r = await call({ roomId, batchId });
    return { ok: r.ok, error: r.error, packages: r.packages as unknown as SentPackage[] };
  }, [call, roomId]);
}

export interface DraftRead {
  data: Record<string, unknown> | null;
  version: number;
}

export interface DraftWrite {
  ok: boolean;
  conflict: boolean;
  version: number;
  data: Record<string, unknown> | null;
}

export interface DraftApi {
  get: (name: string) => Promise<DraftRead>;
  put: (name: string, data: Record<string, unknown>, baseVersion?: number) => Promise<DraftWrite>;
  clear: (name: string, form?: string, baseVersion?: number) => Promise<DraftWrite>;
}

/** R49: drafts are files on B, never the room record. R84: writes carry the last seen version. */
export function useDraftApi(): DraftApi {
  const get = useRpc(draftGetRpc);
  const put = useRpc(draftPutRpc);
  const clear = useRpc(draftClearRpc);
  const getRef = useRef(get);
  const putRef = useRef(put);
  const clearRef = useRef(clear);
  getRef.current = get;
  putRef.current = put;
  clearRef.current = clear;
  return useMemo(() => ({
    get: async (name: string) => {
      const r = await getRef.current({ name });
      if (!r.ok) throw new Error(r.error ?? '草稿读取失败');
      return { data: r.data as Record<string, unknown> | null, version: r.version };
    },
    put: async (name: string, data: Record<string, unknown>, baseVersion?: number) => {
      const r = await putRef.current({ name, data, baseVersion });
      if (!r.ok && !r.conflict) throw new Error(r.error ?? '草稿保存失败');
      return { ok: r.ok, conflict: r.conflict, version: r.version, data: r.data as Record<string, unknown> | null };
    },
    clear: async (name: string, form?: string, baseVersion?: number) => {
      const r = await clearRef.current({ name, form: form ?? null, baseVersion });
      if (!r.ok && !r.conflict) throw new Error(r.error ?? '草稿清理失败');
      return { ok: r.ok, conflict: r.conflict, version: r.version, data: r.data as Record<string, unknown> | null };
    },
  }), []);
}
