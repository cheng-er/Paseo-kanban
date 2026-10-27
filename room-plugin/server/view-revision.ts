import {createHash} from 'node:crypto';
import {canonicalJson} from '../shared/core/client-cache.ts';
function structure(value:unknown):unknown{
 if(Array.isArray(value))return value.map(structure);
 if(value&&typeof value==='object'){
  const row=value as Record<string,unknown>;
  return Object.fromEntries(Object.entries(row).filter(([key])=>
   // 0.19 perf: raw card/popover consumers need new payloads when minute-based warning text changes.
   !['elapsedMs','visitMs','spentMs','totalMs'].includes(key)&&!(key==='quietMs'&&'enteredAt' in row)
  ).map(([key,v])=>[key,structure(v)]));
 }
 return value;
}
// 0.19 perf: legacy discussions retain their existing 30 second elapsed buckets.
function legacyBucket(value:unknown):unknown{
 if(Array.isArray(value))return value.map(legacyBucket);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,key==='elapsedMs'&&typeof v==='number'?Math.floor(v/30000):legacyBucket(v)]));
 return value;
}
export function viewRevision(view:unknown,worker:string){return createHash('sha256').update(canonicalJson({worker,view:(view as {kind?:string}|null)?.kind==='controller'?structure(view):legacyBucket(view)})).digest('hex');}
export function verifiedView<T extends {view:Record<string,unknown>|null;error:string|null;worker:string}>(result:T,workerInstance:string,input:{roomId:string;knownRevision?:string;knownWorker?:string},now=Date.now()){
 const revision=result.view&&!result.error?viewRevision(result.view,workerInstance):null;
 const unchanged=!!revision&&result.view?.roomId===input.roomId&&input.knownWorker===workerInstance&&input.knownRevision===revision;
 return {...result,view:unchanged?null:result.view,unchanged,viewRevision:revision,workerInstance,verifiedAt:now,resource:input.roomId,health:result.view?.health as Record<string,unknown>??null};
}
