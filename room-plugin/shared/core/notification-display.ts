export interface NotificationDisplay {roomId:string;title:string;summary:string;fullText:string}
interface Member {kind:string;text:string;lineId?:string|null}
const end='\n【通知全文】\n';
export function notificationEnvelope(roomId:string,members:readonly Member[],fullText:string){
 const notices=members.filter(n=>n.kind!=='host');if(!notices.length)return fullText;
 const short=(text:string,max:number)=>text.replace(/\s+/g,' ').trim().slice(0,max);
 const pair=(text:string)=>{const lines=text.split('\n').filter(Boolean);return lines.length>1?`${short(lines[0],60)} · ${short(lines[1],40)}`:short(lines[0]??'',60);};
 const headline=(text:string)=>{const rules=/^主持人改了规则表[:：]([\s\S]*)$/.exec(text);if(rules)return `主持人改了规则表 · ${rules[1].split('；').filter(Boolean).length} 项`;const line=text.split('\n')[0].replace(/\s+/g,' ').trim();return line.length>55?line.slice(0,54)+'…':line;};
 const first=notices[0],rejection=/^(派活「.*?」(已拒绝|不派))[:：]?\s*(.*)$/.exec(first.text),title=notices.length>1?`${notices.length} 条通知已交给总控`:first.kind==='result'?`${first.lineId??'任务线'} 回报已核对`:first.kind==='interrupted'?`${first.lineId??'任务线'} 被打断 · 等你核对`:rejection?rejection[1]:headline(first.text);
 const summary=rejection&&notices.length===1?short(rejection[3],40)||'主持人未填写理由':notices.slice(0,3).map(n=>pair(n.text)).join('\n');
 return `【讨论室通知 · ${roomId}】\n${JSON.stringify({title,summary})}${end}${fullText}`;
}
/**
 * v4.1 divider text, a short phrase like「17:04 · L1 交付」: the time it was handed over, then the
 * title (a checked result reads「Lx 交付」). The summary is left to the full text behind the divider
 * (and the delivery card that follows). Git hashes in a title are shortened for display.
 */
export function notificationLine(d:Pick<NotificationDisplay,'title'>,time=''):string{
 const shortHash=(text:string)=>text.replace(/\b[0-9a-f]{12,}/gi,m=>/[a-f]/i.test(m)?m.slice(0,7):m);
 const title=shortHash(d.title).replace(/^(\S+) 回报已核对$/,'$1 交付');
 return time?`${time} · ${title}`:title;
}
/** Only plugin-generated notification envelopes change presentation; model input remains whole. */
export function readNotificationDisplay(text:string):NotificationDisplay|null{
 const head=text.match(/^【讨论室通知 · ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})】\r?\n/i);if(!head)return null;
 const tail=text.indexOf(end,head[0].length);if(tail<0)return null;
 let meta:unknown;try{meta=JSON.parse(text.slice(head[0].length,tail));}catch{return null;}
 if(!meta||typeof meta!=='object'||!('title' in meta)||!('summary' in meta)||typeof meta.title!=='string'||typeof meta.summary!=='string')return null;
 return {roomId:head[1],title:meta.title,summary:meta.summary,fullText:text.slice(tail+end.length)};
}
