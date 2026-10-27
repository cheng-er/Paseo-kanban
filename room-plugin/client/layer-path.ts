import type {ControllerView} from '../shared/core/controller-view.ts';

export type LayerPath={taskId?:string;lineId?:string};
export function linePath(view:Pick<ControllerView,'tasks'>,lineId:string):LayerPath{
 return {taskId:view.tasks?.find(t=>t.stages.some(s=>s.lineIds.includes(lineId)))?.id??'@lines',lineId};
}
export function parentPath(path:LayerPath):LayerPath{return path.lineId?{taskId:path.taskId}:{};}
// 0.17.0: cached navigation can outlive a line or its parent task.
export function validLayerPath(view:Pick<ControllerView,'tasks'|'lines'>,path:LayerPath):LayerPath{
 if(!path.taskId)return {};
 const task=view.tasks?.find(t=>t.id===path.taskId),lines=path.taskId==='@lines'?view.lines.filter(l=>linePath(view,l.id).taskId==='@lines'):task?view.lines.filter(l=>task.stages.some(s=>s.lineIds.includes(l.id))):null;
 if(!lines||path.taskId==='@lines'&&!lines.length)return {};
 return path.lineId&&lines.some(l=>l.id===path.lineId)?{taskId:path.taskId,lineId:path.lineId}:{taskId:path.taskId};
}
