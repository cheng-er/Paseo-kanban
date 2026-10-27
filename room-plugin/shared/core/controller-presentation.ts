import type {ControllerLineView} from './controller-view.ts';
export {decidedElsewhereText} from './decision-feedback.ts';
export function linePresentation(line:Pick<ControllerLineView,'done'|'current'|'phase'|'label'>){
 const aborted=!!line.current?.aborted||line.phase==='stopped'||line.phase==='canceled';
 return {aborted,completed:line.done&&!aborted,label:aborted?'已中止':line.label,tone:aborted?'aborted':line.done?'done':line.phase==='running'?'running':['permission','interrupted','error'].includes(line.phase)?'attention':'checking'};
}
export function displayModel(rows:readonly {provider:string;model:string;title:string}[],provider:string,model:string|null){return rows.find(r=>r.provider===provider&&r.model===model)?.title??(model?'模型名称尚未取得':'请选择模型');}
export function displayProvider(id:string,label?:string){return label&&label!==id?label:id.slice(0,1).toUpperCase()+id.slice(1);}
export function queuedReportCount(notices:readonly {kind:string;status:string}[]){return notices.filter(n=>n.status==='queued'&&(n.kind==='result'||n.kind==='interrupted')).length;}
export function readOnlyExplanation(reason:string|null){
 if(/未来版本|未知事件|不支持.*协议|最低写者/.test(reason??''))return '记录由较新的插件写入，当前只能查看。请加载支持这份记录的插件版本后再操作。';
 if(/写锁|另一实例/.test(reason??''))return '这份记录正由另一实例使用，当前只能查看。请确认其他实例已退出，再重新加载任务台插件。';
 return '房间记录写入失败，操作已停用。请检查记录目录权限和磁盘空间，修复后重新加载任务台插件；记录不完整时请先恢复完整备份。';
}
export function tierDisplayName(alias:string|undefined,modelName:string|null,previous:string){return alias?`${modelName??'模型名称尚未取得'} · ${alias}`:previous;}
export function taskModelLabel(config:{name:string;model:string|null;alias?:string},modelName?:string|null,requestedTier?:string){
 const tier=config.alias??requestedTier??config.name;
 const frozen=config.name.split(' · ').filter(part=>part!==tier).join(' · ');
 const model=modelName??frozen;
 return `${tier} · ${model&&model!==config.model&&model!==tier?model:'模型名称尚未取得'}`;
}
export function liveLineElapsed(line:Pick<ControllerLineView,'elapsedMs'|'done'|'phase'|'current'>,observedAt:number,now:number){
 return line.elapsedMs+(!line.done&&!line.current?.unobserved&&['running','permission'].includes(line.phase)?Math.max(0,now-observedAt):0);
}

/** F4-I2: actions started from a menu have no button of their own to say "发送中", so the panel says it. */
const MENU_SENDING:Record<string,string>={pause:'正在暂停整个房间',unpause:'正在恢复房间'};
export function menuSendingText(pending:ReadonlySet<string>):string|null{
 for(const key of pending){const text=MENU_SENDING[key];if(text)return text+' · 发送中…';}
 return null;
}

/** F4-m9: 停止 only makes sense while something can still be stopped. */
const STOPPABLE=new Set(['dispatching','running','permission','canceled']);
export function canStopLine(line:{done:boolean;phase:string;current?:{aborted?:string|null}|null}):boolean{return !line.done&&!line.current?.aborted&&STOPPABLE.has(line.phase);}
/** 0.15: ending the 任务台 keeps the controller conversation unless the host ticks 同时归档这个对话. */
/** R05: why 结束任务台 offers no 同时归档这个对话; null when it does, or there is nothing to archive. */
export function finishArchiveNote(kind:string|undefined):string|null{
  if(kind==='taken-over')return '这个总控对话是接管来的，插件不替你归档；结束后它留着，不需要了请在原生界面归档。';
  if(kind==='setting-off')return '会话管理里关了「房间结束时归档总控」，这次不会归档总控对话；要归档请在原生界面操作。';
  return null;
}
export const FINISH_TEXT='停掉还在跑的派活、核对残留，按设置归档子智能体的会话。不勾下面这项，总控对话留着当普通对话继续用；已登记的任务记录保留，只读。';
