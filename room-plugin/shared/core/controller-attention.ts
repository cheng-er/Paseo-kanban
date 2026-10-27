import {currentRound,type ControllerState} from './controller.ts';
export type AttentionKind='dispatch'|'task'|'question'|'permission'|'unknown'|'quiet';
export interface AttentionItem {
  id:string;kind:AttentionKind;priority:number;title:string;counted:boolean;
  batchId?:string;lineId?:string;agentId?:string;pendingIds?:string[];noticeId?:string;
  /** 0.15: a task the controller laid out, waiting for 开始 / 不建. */
  taskId?:string;revision?:number;
  questionId?:string;
  action:'approve-batch'|'task-confirm'|'question-answer'|'open-agent'|'notice-decision'|'line-detail'|'pending-retry';
}
export interface PermissionAgent {id:string;status:string;rawStatus?:string;archivedAt?:string|null;activeTurnId?:string|null;pendingPermissions:{id:string;name:string;kind:string;title:string|null}[]}
export function projectAttention(c:ControllerState,agents:Map<string,PermissionAgent>):{items:AttentionItem[];count:number}{
  const items:AttentionItem[]=[],groups=new Map<string,typeof c.pending>();
  for(const pending of c.pending.filter(p=>p.decision===null)){
    const id=pending.batchId??pending.id,list=groups.get(id)??[];list.push(pending);groups.set(id,list);
  }
  for(const [id,pending] of groups)items.push({id:'dispatch-'+id,batchId:id,kind:'dispatch',priority:0,title:pending.length+' 条派活等你同意',counted:true,pendingIds:pending.map(p=>p.id),action:'approve-batch'});
  for(const t of [...(c.tasks??[])].sort((a,b)=>a.n-b.n))if(t.status==='proposed')items.push({id:`task-${t.id}-v${t.revision}`,kind:'task',priority:0,title:`${t.id} ${t.title}`,counted:true,taskId:t.id,revision:t.revision,action:'task-confirm'});
  for(const q of c.questions??[])if(q.answer===null)items.push({id:`question-${q.id}`,kind:'question',priority:0,title:`${q.id} 等你拍板${q.taskId?` · ${q.taskId}`:''}`,counted:true,questionId:q.id,action:'question-answer'});
  for(const p of c.pending){const line=p.lineId?c.lines.find(l=>l.id===p.lineId):undefined;if(p.decision===true&&p.dispatchError&&(!line||!currentRound(line)))items.push({id:'pending-unknown-'+p.id,kind:'unknown',priority:2,title:'已同意，派出待核：'+p.input.title,counted:true,pendingIds:[p.id],...(p.lineId?{lineId:p.lineId}:{}),action:'pending-retry'});}
  const permissions=new Set<string>();
  const permission=(agentId:string,lineId?:string)=>{
    const a=agents.get(agentId);if(permissions.has(agentId)||!a||a.archivedAt||!(a.rawStatus==='running'||a.status==='running'||a.activeTurnId)||!a.pendingPermissions.length)return;permissions.add(agentId);
    items.push({id:'permission-'+agentId,kind:'permission',priority:1,title:(lineId??'总控')+' 等会话批准',counted:true,agentId,...(lineId?{lineId}:{}),action:'open-agent'});
  };
  if(c.agentId)permission(c.agentId);
  for(const line of c.lines){if(line.done)continue;const round=currentRound(line);if(!round)continue;
    if(round.agentId)permission(round.agentId,line.id);
    if(round.dispatchUnknown)items.push({id:'dispatch-unknown-'+line.id+'-'+round.n,kind:'unknown',priority:2,title:line.id+' 派出结果未知',counted:true,lineId:line.id,...(round.agentId?{agentId:round.agentId}:{}),action:'line-detail'});
    else if(round.phase==='interrupted')items.push({id:'interrupted-'+line.id+'-'+round.n,kind:'unknown',priority:2,title:line.id+' 中断待核',counted:!round.permissionExpired,lineId:line.id,...(round.agentId?{agentId:round.agentId}:{}),action:'line-detail'});
    if(round.phase==='running'&&!round.waiting&&round.quietEpisode)items.push({id:round.quietEpisode,kind:'quiet',priority:3,title:line.id+' 没动静',counted:true,lineId:line.id,...(round.agentId?{agentId:round.agentId}:{}),action:'line-detail'});
  }
  const batches=new Set<string>();
  for(const n of c.notices.filter(n=>n.status==='unknown')){const id=n.prepared?.messageId??n.messageId;if(batches.has(id))continue;batches.add(id);items.push({id:'notice-'+id,kind:'unknown',priority:2,title:'送达不明',counted:true,noticeId:n.id,action:'notice-decision'});}
  items.sort((a,b)=>a.priority-b.priority);
  return {items,count:items.reduce((n,i)=>n+(i.counted?(i.kind==='dispatch'?i.pendingIds?.length??1:1):0),0)};
}
