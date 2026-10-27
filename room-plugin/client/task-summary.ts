import type {ControllerView,TaskView} from '../shared/core/controller-view.ts';
import {fmtSpan} from '../shared/core/tasks.ts';
import {providerDisplayName} from '../shared/core/provider-policy.ts';

export function taskActivity(view:Pick<ControllerView,'lines'>,t:TaskView){
 const s=t.stages[t.currentIndex],head=s?`${s.id} ${s.name}`:'';
 const lines=view.lines.filter(l=>!l.done&&s?.lineIds.includes(l.id));
 const error=lines.find(l=>l.phase==='error'||l.current?.aborted);
 if(error)return {text:`${head} · ${error.id} 出错：${error.current?.aborted||error.current?.action||'请核对'}`,tone:'danger' as const,icon:'TriangleAlert'};
 if(s?.stuck)return {text:`${head} · 已 ${fmtSpan(s.quietMs)} 没推进`,tone:'warn' as const,icon:'Clock'};
 if(!s)return {text:t.status==='dropped'?'已放弃':'已完成',tone:'normal' as const,icon:null};
 const worker=s.worker;
 return {text:`${head} · ${worker?.kind==='line'?`${providerDisplayName(worker.provider)} ${worker.label}`:`总控在做 ${fmtSpan(s.spentMs)}`}`,tone:'normal' as const,icon:null};
}
export function sortActiveTasks(view:Pick<ControllerView,'tasks'|'lines'>){
 const rank=(t:TaskView)=>({danger:0,warn:1,normal:2}[taskActivity(view,t).tone]);
 const changed=(t:TaskView)=>Math.max(0,...view.lines.filter(l=>t.stages.some(s=>s.lineIds.includes(l.id))).map(l=>l.lastChangedSeq??0));
 const time=(t:TaskView)=>Math.max(Date.parse(t.confirmedAt??t.proposedAt)||0,...t.stages.map(s=>Date.parse(s.enteredAt??'')||0));
 return (view.tasks??[]).filter(t=>t.status==='active').sort((a,b)=>rank(a)-rank(b)||changed(b)-changed(a)||time(b)-time(a)||a.n-b.n);
}
