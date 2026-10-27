import type {ControllerView,ControllerLineView} from './controller-view.ts';
export interface StageGroup {id:string;number:number|null;title:string;status:'done'|'active'|'future'|'outside';collapsed:boolean;planned:string[];lines:ControllerLineView[]}
export function stageCompletion(group:Pick<StageGroup,'lines'|'planned'>){
 return `${group.lines.filter(line=>line.done).length}/${group.lines.length||group.planned.length} 完成`;
}
export function stageGroups(view:Pick<ControllerView,'executionPlan'|'lines'>):StageGroup[]{
  const plan=view.executionPlan;if(!plan)return [{id:'unplanned',number:null,title:'尚未登记阶段',status:'outside',collapsed:false,planned:[],lines:view.lines}];
  return [...plan.definition.stages.map((stage,i)=>{const number=i+1,status=plan.completed.includes(number)?'done' as const:plan.active===number?'active' as const:'future' as const;return {id:stage.id,number,title:`阶段 ${number} · ${stage.title}`,status,collapsed:status==='done'||status==='future',planned:stage.items.map(item=>item.title),lines:view.lines.filter(line=>line.phaseNumber===number)};}),{id:'outside',number:null,title:'未归类',status:'outside' as const,collapsed:false,planned:[],lines:view.lines.filter(line=>line.phaseNumber===undefined)}];
}
