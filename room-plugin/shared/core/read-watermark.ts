import type {RoomEvent} from './record.ts';
import type {ControllerState} from './controller.ts';
import type {CachePartition} from './client-cache.ts';

/** Project changes from the ledger; drawing time and native status never advance seq. */
export function lineChangedSeqs(state:ControllerState,events:RoomEvent[]):Record<string,number>{
 const seqs:Record<string,number>={};
 const touch=(id:string|null|undefined,seq:number)=>{if(id&&state.lines.some(line=>line.id===id))seqs[id]=Math.max(seqs[id]??0,seq);};
 for(const event of events){
  if('line_id' in event)touch(event.line_id,event.seq);
  if('notice_id' in event){const ids='member_ids' in event?event.member_ids??[event.notice_id]:[event.notice_id];for(const notice of state.notices)if(ids.includes(notice.id))touch(notice.lineId,event.seq);}
  if('archive_id' in event)touch(state.archives?.find(archive=>archive.id===event.archive_id)?.lineId,event.seq);
  if('pending_id' in event){const pending=state.pending.find(item=>item.id===event.pending_id);touch(pending?.lineId??pending?.input.line,event.seq);}
 }
 return seqs;
}
/**
 * 0.13.2 D01: read state is kept per line. Entries live in the same partition.readSeq map,
 * keyed by JSON [roomId, lineId]. A pre-0.13.2 room-level entry (key = roomId) meant
 * "everything up to this seq was seen" and stays a floor for every line of that room.
 */
export function lineReadKey(roomId:string,lineId:string):string{return JSON.stringify([roomId,lineId]);}
export function lineReadSeq(partition:CachePartition,roomId:string,lineId:string):number{
 const own=partition.readSeq[lineReadKey(roomId,lineId)],legacy=partition.readSeq[roomId];
 return Math.max(Number.isSafeInteger(own)?own:0,Number.isSafeInteger(legacy)?legacy:0);
}
export function markRead(partition:CachePartition,roomId:string,lineId:string,seq:number):boolean{
 if(!Number.isSafeInteger(seq)||seq<0)throw Error('已读序号无效');
 if(!lineId)throw Error('已读缺少任务线');
 if(seq<=lineReadSeq(partition,roomId,lineId))return false;
 partition.readSeq[lineReadKey(roomId,lineId)]=seq;return true;
}
export function readForeground(appState:string|null|undefined,visibility?:string):boolean{return visibility===undefined?appState==='active':visibility==='visible';}

/** Geometry stays in the mounted instance; only the per-line watermarks are persisted. Row ids are line ids. */
export function createReadTracker(mark:(lineId:string,seq:number)=>void,onAnchor:(id:string,y:number)=>void){
 const groups=new Map<string,number>(),rows=new Map<string,{group:string;y:number;height:number;seq:number}>();let width=0,height=0;
 const position=(row:{group:string;y:number})=>{const top=groups.get(row.group);return top===undefined?null:top+row.y;};
 const update=()=>{for(const [id,row]of rows){const y=position(row);if(y!==null)onAnchor(id,y);}};
 return {
  group(id:string,y:number){if(Number.isFinite(y)&&y>=0){groups.set(id,y);update();}},
  row(id:string,group:string,y:number,rowHeight:number,seq:number){if(Number.isFinite(y)&&y>=0&&Number.isFinite(rowHeight)&&rowHeight>0&&Number.isSafeInteger(seq)&&seq>=0){rows.set(id,{group,y,height:rowHeight,seq});update();}},
  layout(w:number,h:number){width=w>0?w:0;height=h>0?h:0;},
  scroll(y:number,visibleHeight=height){if(width<=0||height<=0||visibleHeight<=0||!Number.isFinite(y))return;for(const [id,row]of rows){const top=position(row);if(top!==null&&top+row.height>y&&top<y+visibleHeight)mark(id,row.seq);}},
  retain(visible:{id:string;seq:number}[]){const kept=new Map(visible.map(row=>[row.id,row.seq]));for(const [id,row]of rows){if(!kept.has(id))rows.delete(id);else row.seq=kept.get(id)!;}},
 };
}
