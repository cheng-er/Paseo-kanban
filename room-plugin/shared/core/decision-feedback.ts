/** The server's winning decision is the only authority across devices. */
/** Device-local HH:MM (B11): the client formats; the server only carries the ISO instant. */
function localTime(ts:unknown):string|null{
 if(typeof ts!=='string')return null;const d=new Date(ts);
 return Number.isFinite(d.getTime())?`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`:null;
}
export function decisionFeedback(action:string,result:{status?:unknown;approved?:unknown;decidedAt?:unknown;results?:unknown;error?:unknown;note?:unknown}|undefined):string|null {
 if(!result)return null;
 const at=localTime(result.decidedAt),when=at?`（${at}）`:'';
 if(result.status==='already_decided'){
  if(typeof result.approved==='boolean'){
   const winner=result.approved?'同意':'不派',mine=action==='approve'?'同意':action==='reject'?'不派':null;
   return `这条已在另一端${winner}${when}${mine?`，${mine}没有生效`:'，没有生效'}`;
  }
  return typeof result.error==='string'?result.error:'这条已在另一端处理';
 }
 if(action==='approve-batch'&&Array.isArray(result.results)){
  for(const entry of result.results){const message=decisionFeedback('approve',entry);if(message)return message;}
 }
 if(result.status!=='already_processed'||typeof result.approved!=='boolean'||!['approve','reject'].includes(action))return null;
 if(result.approved===(action==='approve'))return typeof result.note==='string'?result.note+when:null;
 return `已在另一台设备处理：${result.approved?'已同意':'不派'}${when}`;
}

/** F4-A5: an open approve / reject dialog whose request another device already decided. */
export function decidedElsewhereText(decided:{id:string;approved:boolean;decidedAt:string|null}[]|undefined,ids:readonly string[]):string{
 const hit=decided?.find(d=>ids.includes(d.id));
 if(!hit)return '已在另一台设备处理';
 const at=localTime(hit.decidedAt);
 return `已在另一台设备处理：${hit.approved?'已同意':'不派'}${at?`（${at}）`:''}`;
}
