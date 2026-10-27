import type {ControllerView} from './controller-view.ts';
import {linePresentation} from './controller-presentation.ts';
import {stageGroups} from './stage-groups.ts';
export {stageCompletion} from './stage-groups.ts';

export type ProgressKind='completed'|'running'|'attention'|'aborted'|'checking';
export function panelProgress(view:Pick<ControllerView,'lines'|'pending'>){
 const pendingLines=new Set(view.pending.map(r=>r.input.line).filter(Boolean));
 const segments=view.lines.map(line=>{
  const state=linePresentation(line);
  const kind:ProgressKind=state.aborted?'aborted':state.completed?'completed':pendingLines.has(line.id)||line.current?.quiet||state.tone==='attention'?'attention':state.tone==='running'?'running':'checking';
  const label=kind==='attention'&&pendingLines.has(line.id)?'等你同意':state.label;
  return {id:line.id,phase:line.phaseNumber,kind,label:`${line.id} · ${line.title} · ${label}`};
 });
 for(const request of view.pending)if(!request.input.line||!view.lines.some(l=>l.id===request.input.line))segments.push({id:request.id,phase:request.input.phaseNumber,kind:'attention',label:`${request.input.title} · 等你同意`});
 const counts=Object.fromEntries((['completed','running','attention','aborted','checking'] as const).map(kind=>[kind,segments.filter(s=>s.kind===kind).length])) as Record<ProgressKind,number>;
 const labels={completed:'完成',running:'进行中',attention:'等你',aborted:'中止',checking:'等总控'};
 return {segments,counts,summary:(Object.keys(labels) as ProgressKind[]).filter(k=>counts[k]).map(k=>`${counts[k]} ${labels[k]}`).join(' · ')||'还没派出任务线'};
}
export function visibleStageGroups(view:Pick<ControllerView,'executionPlan'|'lines'>){return stageGroups(view).filter(g=>g.number!==null||g.lines.length>0||g.id==='unplanned');}
