import {putResource,readResource,type CachePartition,type CachedResource} from '../shared/core/client-cache.ts';
import {resourceKey} from './cache-scope.tsx';
import {acceptRoomReply,type RoomReply,type VerifiedRoomReply as WireReply} from '../shared/core/cached-view.ts';
export async function fetchRoomResource(partition:CachePartition,roomId:string,call:(input:{roomId:string;knownRevision?:string;knownWorker?:string})=>Promise<WireReply>,evict?:(id:string)=>void):Promise<RoomReply>{
 const snapshot=readResource<RoomReply>(partition,'room:'+roomId),response:WireReply=await call({roomId,...snapshot?.revision&&snapshot.worker?{knownRevision:snapshot.revision,knownWorker:snapshot.worker}:{}});
 const data=acceptRoomReply(roomId,response,snapshot);
 for(const id of putResource(partition,'room:'+roomId,{data,updatedAt:Date.now(),worker:response.workerInstance??null,revision:response.viewRevision??null}))evict?.(id);
 return data;
}
export function evictQueryRoom(client:{removeQueries:Function},partition:CachePartition,id:string){client.removeQueries({queryKey:resourceKey(partition,'room:'+id),exact:true});}
