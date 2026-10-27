import type {DispatchReceipt} from './dispatch-receipt.ts';
import {silenceMessage,RESTART_WARNING} from './controller-silence.ts';
import {queuedReportCount} from './controller-presentation.ts';
import {callerLabel} from './caller-fact.ts';
import type {RoomState} from './state.ts';
import type {RoomEvent} from './record.ts';
import {taskModelLabel} from './controller-presentation.ts';
import type {ControllerRound} from './controller.ts';
import {findStage,findTask,stageSpentMs} from './tasks.ts';
import {questionSpec,type ControllerQuestion} from './questions.ts';
import {reportSummary} from './report-summary.ts';
function dispatchStatus(done:boolean,round:Pick<ControllerRound,'aborted'|'phase'|'sent'|'dispatchUnknown'|'checks'>){
 return round.aborted||round.phase==='stopped'||round.phase==='canceled'?'已中止':done?'完成':round.phase==='interrupted'?'被打断 · 中断待核':round.dispatchUnknown?'派出结果未知':round.phase==='error'?(round.sent?'出错':'派出失败'):round.checks?'已回报':round.sent?'已派出':'派出中';
}
export interface RoomCardData {
 schemaVersion:1;roomId:string;sourceSeq:number;occurredAt:string;type:'question'|'plan'|'stage'|'dispatch'|'delivery'|'quiet'|'summary'|'controller-alert'|'connection'|'task-proposal'|'task-line'|'task-done';title:string;
 question?:ControllerQuestion;
 timezone?:string;warning?:string;
 text?:string;lineId?:string;round?:number;batchId?:string;active?:boolean;
 /** controller-alert: the silence episode this card was written for (F4-N2). */
 episode?:string;passed?:number;total?:number;
 rows?:{id:string;title:string;model:string;approved:boolean|null;reason:string;status?:string;provider?:string;tier?:string;configName?:string;modelLabel?:string;stageLabel?:string;receipt?:DispatchReceipt|null}[];
 /** 0.15 任务台: task cards, and the 「T3 · 第 2 阶段」 label on dispatch and delivery cards. */
 taskId?:string;revision?:number;status?:string;stageLabel?:string;startedAt?:string;totalMs?:number;
 stages?:{id:string;name:string;added:boolean;entered:boolean;spentMs:number}[];
}
export interface RoomCard {id:string;data:RoomCardData}
function readableReceipt(value:unknown):boolean {
 if(value==null)return true;if(typeof value!=='object')return false;const r=value as DispatchReceipt;
 const model=(value:unknown)=>value===null||typeof value==='string';
 return !!r.requested&&typeof r.requested.tier==='string'&&model(r.requested.model)&&(r.requested.config===null||!!r.requested.config&&model(r.requested.config.model))&&!!r.effective&&typeof r.effective.name==='string'&&model(r.effective.model)&&(r.actual===null||!!r.actual&&typeof r.actual.displayName==='string')&&['原会话','新会话','尚未决定'].includes(r.session)&&(r.callerChecked==null||typeof r.callerChecked==='boolean')&&(r.remapChain===undefined||Array.isArray(r.remapChain)&&r.remapChain.every(h=>h&&typeof h.from==='string'&&typeof h.to==='string'));
}
export function readRoomCard(value:unknown):RoomCardData|null {
 if(!value||typeof value!=='object')return null;const d=value as RoomCardData;
 if(d.schemaVersion!==1||typeof d.roomId!=='string'||!Number.isSafeInteger(d.sourceSeq)||typeof d.occurredAt!=='string'||typeof d.title!=='string'||!['question','plan','stage','dispatch','delivery','quiet','summary','controller-alert','connection','task-proposal','task-line','task-done'].includes(d.type))return null;
 if(d.type==='question'){const q=d.question;if(!q||!/^Q[1-9][0-9]*$/.test(q.id))return null;try{questionSpec(q.question,q.options,q.recommend,q.taskId);}catch{return null;}if(q.answer!==null&&!q.options.some(o=>o.key===q.answer))return null;}
 if(d.rows!==undefined&&(!Array.isArray(d.rows)||d.rows.some(r=>!r||typeof r.id!=='string'||typeof r.title!=='string'||typeof r.model!=='string'||typeof r.reason!=='string'||r.status!==undefined&&typeof r.status!=='string'||![true,false,null].includes(r.approved))))return null;
 if(d.rows?.some(r=>['provider','tier','configName','modelLabel','stageLabel'].some(key=>r[key as keyof typeof r]!==undefined&&typeof r[key as keyof typeof r]!=='string')))return null;
 if(d.rows?.some(r=>!readableReceipt(r.receipt)))return null;
 for(const key of ['text','lineId','batchId','timezone','warning','episode','taskId','status','stageLabel','startedAt'] as const)if(d[key]!==undefined&&typeof d[key]!=='string')return null;
 for(const key of ['round','passed','total','revision','totalMs'] as const)if(d[key]!==undefined&&(!Number.isSafeInteger(d[key])||d[key]!<0))return null;
 if(d.active!==undefined&&typeof d.active!=='boolean')return null;
 if(d.stages!==undefined&&(!Array.isArray(d.stages)||d.stages.some(st=>!st||typeof st.id!=='string'||typeof st.name!=='string'||typeof st.added!=='boolean'||typeof st.entered!=='boolean'||!Number.isSafeInteger(st.spentMs)||st.spentMs<0)))return null;
 return d;
}
export function roomCards(state:RoomState,events:RoomEvent[]):RoomCard[]{
 const c=state.controller;if(!c)return [];const cards:RoomCard[]=[];
 const base=(e:RoomEvent,type:RoomCardData['type'],title:string):RoomCardData=>({schemaVersion:1,roomId:state.roomId,sourceSeq:e.seq,occurredAt:e.ts,timezone:c.timezone,type,title});
 const modern=events[0]?.event==='room_created'&&events[0].protocol==='controller-2';
 const upgrade=events.find(e=>e.event==='controller_protocol_upgraded');
 if(!modern){const first=events[0];if(first)cards.push({id:'room-'+state.roomId+'-summary',data:{...base(first,'summary',state.shortName+' · 任务台'),text:`${c.lines.length} 条任务线 · ${c.executionPlan?'已登记阶段':'尚未登记阶段'}`}});if(!upgrade)return cards;}
 const connectionSource=modern?events[0]:upgrade!;cards.push({id:'room-'+state.roomId+'-connection',data:{...base(connectionSource,'connection','后台连接核对'),active:false}});
 const seenBatches=new Set<string>(),seenQuiet=new Set<string>(),alertCardIndex=new Map<string,{at:number;stall:string}>();
 const tasks=c.tasks??[],label=(stageId:string|undefined):{stageLabel?:string}=>{const hit=stageId?findStage(tasks,stageId):undefined;return hit?{stageLabel:`${hit.task.id} · 第 ${hit.index+1} 阶段`}:{};};
 for(const e of modern?events:events.filter(e=>e.seq>upgrade!.seq)){
  if(e.event==='question_asked'){
   const q=c.questions?.find(q=>q.id===e.question_id);if(q)cards.push({id:`room-${state.roomId}-question-${q.id}`,data:{...base(e,'question',`${q.id} ${q.answer===null?'等你拍板':'已回答'}${q.taskId?` · ${q.taskId}`:''}`),question:{...q,options:q.options.map(o=>({...o}))}}});
  }else if(e.event==='controller_banner_shown'){
   const tail=events.filter(n=>n.seq>e.seq),rebound=tail.some(n=>n.event==='controller_rebound'&&n.previous_agent_id===e.banner.agentId),active=c.silence?.banner?.episode===e.banner.episode;
   const restarts=tail.filter(n=>n.event==='controller_restart_requested'&&n.agent_id===e.banner.agentId),restarting=active&&restarts.some(n=>n.event==='controller_restart_requested'&&!tail.some(end=>end.event==='controller_restart_completed'&&end.request_id===n.request_id));
   const cleared=tail.find((n):n is Extract<RoomEvent,{event:'controller_banner_cleared'}>=>n.event==='controller_banner_cleared'&&n.episode===e.banner.episode);
   const data={...base(e,'controller-alert',rebound?'已换总控':!active?'总控已恢复':restarting?'重启中':silenceMessage(e.banner,queuedReportCount(c.notices),Date.now())),active,text:RESTART_WARNING,episode:e.banner.episode};
   // §7/m3: one card per stall, updated in place. A recovered card says what recovered
   // and stamps the clear time so the client can show local time.
   if(!active&&!rebound&&cleared){data.occurredAt=cleared.ts;data.title=`总控已恢复 · ${cleared.reason}`;}
   // F4-N2b: a stall is one controller turn. Banners that come back within the same turn
   // (activity cleared it, the turn went quiet again) update the same card; a stall in a
   // later turn gets a new card at the end of the conversation. The first card keeps the
   // pre-F4 id so cards already in timelines are still updated in place.
   const agentKey=e.banner.agentId,stall=e.banner.turnId?'turn:'+e.banner.turnId:'episode:'+e.banner.episode,last=alertCardIndex.get(agentKey);
   const legacy=`room-${state.roomId}-controller-alert-${agentKey}`;
   if(last&&last.stall===stall)cards[last.at]={id:cards[last.at].id,data};
   else{const id=last?`${legacy}-s${e.seq}`:legacy;alertCardIndex.set(agentKey,{at:cards.length,stall});cards.push({id,data});}
  }else if(e.event==='execution_plan_registered')cards.push({id:`room-${state.roomId}-plan-${e.seq}`,data:{...base(e,'plan',`排了 ${e.definition.stages.length} 个阶段`),text:e.definition.stages.map((s,i)=>`${i+1}. ${s.title}`).join('\n')}});
  else if(e.event==='execution_stage_entered')cards.push({id:`room-${state.roomId}-stage-${e.seq}`,data:{...base(e,'stage',`进入阶段 ${e.phase}`),text:e.previous===null?'':`阶段 ${e.previous} 已完成`}});
  else if(e.event==='dispatch_pending'){
   const batch=e.batch_id??e.pending_id;if(seenBatches.has(batch))continue;seenBatches.add(batch);
   const pending=c.pending.filter(p=>(p.batchId??p.id)===batch);
   cards.push({id:`room-${state.roomId}-dispatch-${batch}`,data:{...base(e,'dispatch',pending.some(p=>p.decision===null)?`${pending.filter(p=>p.decision===null).length} 条派活等你同意`:'派活已处理'),batchId:batch,rows:pending.map(p=>{const line=c.lines.find(line=>line.id===p.lineId),planned=events.find(event=>event.event==='round_planned'&&event.command_id===p.commandId),round=planned?.event==='round_planned'?line?.rounds.find(round=>round.n===planned.round):line?.rounds[0];return {id:p.id,title:p.input.title,model:p.config.model,provider:p.config.provider,tier:p.config.alias??p.input.tier,configName:p.config.name,modelLabel:taskModelLabel(p.config,round?.receipt?.actual?.displayName,p.input.tier),receipt:round?.receipt??p.receipt??null,approved:p.decision,...label(round?.taskStage??p.input.taskStage),reason:(p.reason?p.reason+' · ':'')+callerLabel((round?.receipt??p.receipt)?.callerChecked),...(p.invalidationReason?{status:'同意后内容改了，请重新确认'}:{}),...(p.decision===true&&line&&round?{status:dispatchStatus(line.done,round)}:{})};})}});
  }else if(e.event==='round_planned'){
   const line=c.lines.find(l=>l.id===e.line_id),round=line?.rounds.find(r=>r.n===e.round);if(!line||!round||c.pending.some(p=>p.lineId===line.id&&p.commandId===e.command_id))continue;
    const status=dispatchStatus(line.done,round);
   cards.push({id:`room-${state.roomId}-dispatch-${line.id}-${round.n}`,data:{...base(e,'dispatch',`${line.id} · ${status}`),lineId:line.id,round:round.n,...label(round.taskStage),rows:[{id:`${line.id}-${round.n}`,title:line.title,model:round.config.model,provider:round.config.provider,tier:round.config.alias??round.requestedTier,configName:round.config.name,modelLabel:taskModelLabel(round.config,round.receipt?.actual?.displayName,round.requestedTier),receipt:round.receipt??null,approved:null,reason:callerLabel(round.receipt?.callerChecked),status}]}});
  }else if(e.event==='round_checked'){
   const line=c.lines.find(l=>l.id===e.line_id);if(!line)continue;
   cards.push({id:`room-${state.roomId}-delivery-${e.seq}`,data:{...base(e,'delivery',`${line.id} · ${line.title}`),lineId:line.id,round:e.round,...label(line.rounds.find(round=>round.n===e.round)?.taskStage),...(line.rounds.find(round=>round.n===e.round)?.injectionRules?.length?{warning:'⚠ 回报里有像指令的文字'}:{}),text:reportSummary(e.report),passed:e.checks.filter(c=>c.status==='passed').length,total:e.checks.length}});
  }else if(e.event==='task_proposed'||e.event==='task_revised'){
   // One card per version; older versions fold to 已被替换. Titles follow the task's current name.
   const t=findTask(tasks,e.task_id);if(!t)continue;const revision=e.event==='task_proposed'?1:e.revision;
   const status=revision<t.revision?'superseded':t.status==='proposed'?'proposed':t.status==='declined'?'declined':t.status==='dropped'&&!t.confirmedAt?'dropped':'confirmed';
   cards.push({id:`room-${state.roomId}-task-${t.id}-v${revision}`,data:{...base(e,'task-proposal',`${t.id} ${t.title}`),taskId:t.id,revision,status,active:status==='proposed',stages:e.stages.map(st=>({id:st.id,name:st.name,added:false,entered:false,spentMs:0})),...(e.note?{text:e.note}:{})}});
  }else if(e.event==='task_confirmed')cards.push({id:`room-${state.roomId}-task-${e.task_id}-start`,data:{...base(e,'task-line',`${e.task_id} 开始`),taskId:e.task_id}});
  else if(e.event==='task_declined')cards.push({id:`room-${state.roomId}-task-${e.task_id}-declined`,data:{...base(e,'task-line',`${e.task_id} 未建，按普通对话处理`),taskId:e.task_id}});
  else if(e.event==='task_stage_added')cards.push({id:`room-${state.roomId}-task-${e.task_id}-add-${e.stage_id}`,data:{...base(e,'task-line',`${e.task_id} 加了阶段：${e.name}`),taskId:e.task_id}});
  else if(e.event==='task_done'){
   const t=findTask(tasks,e.task_id);if(!t)continue;const at=Date.parse(e.ts);
   cards.push({id:`room-${state.roomId}-task-${t.id}-done`,data:{...base(e,'task-done',`${t.id} ${t.title} · 完成`),taskId:t.id,stages:t.stages.map(st=>({id:st.id,name:st.name,added:st.added,entered:!!st.enteredAt,spentMs:stageSpentMs(st,at)})),...(t.confirmedAt?{startedAt:t.confirmedAt,totalMs:Math.max(0,at-Date.parse(t.confirmedAt))}:{})}});
  }else if(e.event==='quiet_changed'&&e.active){
   if(seenQuiet.has(e.episode))continue;seenQuiet.add(e.episode);const line=c.lines.find(l=>l.id===e.line_id),round=line?.rounds.find(r=>r.n===e.round);if(!round)continue;const active=round.quietEpisode===e.episode;
   cards.push({id:`room-${state.roomId}-quiet-${e.episode}`,data:{...base(e,'quiet',`${e.line_id} ${active?'没动静':'已有动静'}`),lineId:e.line_id,round:e.round,active,text:round.action}});
  }
 }
 return cards;
}
