import type {CachedResource} from './client-cache.ts';
export type RoomReply={view:Record<string,unknown>|null;error:string|null;worker:string};
export type VerifiedRoomReply=RoomReply&{unchanged?:boolean;resource?:string;workerInstance?:string;viewRevision?:string|null;verifiedAt?:number};
export function acceptRoomReply(roomId:string,response:VerifiedRoomReply,snapshot:CachedResource<RoomReply>|null):RoomReply{
 if(response.error)throw Error(response.error);
 if(response.resource!==roomId||!response.workerInstance||!response.viewRevision||!Number.isFinite(response.verifiedAt))throw Error('房间核对回包身份或版本不完整');
 if(response.unchanged){if(!snapshot?.revision||snapshot.revision!==response.viewRevision||snapshot.worker!==response.workerInstance||snapshot.data.view?.roomId!==roomId)throw Error('unchanged 缺少匹配的房间快照');return {...snapshot.data,worker:response.worker,error:null};}
 if(response.view?.roomId!==roomId)throw Error('房间核对回包身份不符');
 return {view:response.view,error:null,worker:response.worker};
}
