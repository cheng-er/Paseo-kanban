import type {RoomState} from './state.ts';
export interface ProviderPolicy {controller:boolean;task:boolean;controllerReason:string;taskReason:string;controllerModels?:string[]|null;taskModels?:string[]|null;unavailableReason?:string}
export type ProviderPolicyTable=Record<string,ProviderPolicy>;
export function controllerBypass(provider:string){return provider==='claude'?'bypassPermissions':provider==='codex'?'full-access':'bypass';}
export const DEFAULT_PROVIDER_POLICY:ProviderPolicyTable={
 claude:{controller:true,task:true,controllerReason:'',taskReason:''},codex:{controller:true,task:true,controllerReason:'',taskReason:''},devin:{controller:true,task:true,controllerReason:'',taskReason:''},
 kimi:{controller:false,task:true,controllerReason:'当总控待实测',taskReason:''},grok:{controller:false,task:false,controllerReason:'余额已停用',taskReason:'余额已停用'},
};
export function providerChoice(provider:string,role:'controller'|'task',table:ProviderPolicyTable){
 if(provider.toLowerCase()==='grok')return {enabled:false,reason:table.grok?.[role+'Reason' as 'controllerReason'|'taskReason']||'余额已停用'};
 // 0.18 presets: saved permissions cannot expand the verified controller integration range.
 if(role==='controller'&&!['claude','codex','devin'].includes(provider))return {enabled:false,reason:table[provider]?.unavailableReason||'当总控待实测'};
 const policy=table[provider];return {enabled:policy?.[role]??role==='task',reason:policy?.[role+'Reason' as 'controllerReason'|'taskReason']??(role==='controller'?'当总控待实测':'')};
}
// 0.18 presets: host membership is authoritative; defaults only fill missing preferences.
export function hostProviderPolicy(ids:string[],saved:ProviderPolicyTable):ProviderPolicyTable {
 return Object.fromEntries(ids.map(id=>[id,{...(saved[id]??DEFAULT_PROVIDER_POLICY[id]??{controller:false,task:true,controllerReason:'当总控待实测',taskReason:''})}]));
}
export function blockedGrokModel(model:string|null){return !!model&&/(?:^|[\s/_-])grok(?:$|[\s/_-]|\d)/i.test(model);}
/** Missing/null keeps the existing provider-wide choice; an empty selection enables no host models. */
export function controllerModelChoice(provider:string,model:string|null,table:ProviderPolicyTable){
 const choice=providerChoice(provider,'controller',table);if(!choice.enabled)return choice;
 if(blockedGrokModel(model))return {enabled:false,reason:'Grok 余额已停用'};
 const models=table[provider]?.controllerModels;
 if(models==null)return choice;
 return model&&models.includes(model)?choice:{enabled:false,reason:model?'未在任务台设置中选为主持人模型':'当前主持人模型未确认，请先明确选择模型'};
}
// 0.17.1: missing/null preserves provider-wide access; an explicit selection never falls back.
export function taskModelChoice(provider:string,model:string|null,table:ProviderPolicyTable){
 const choice=providerChoice(provider,'task',table);if(!choice.enabled)return choice;
 if(blockedGrokModel(model))return {enabled:false,reason:'Grok 余额已停用'};
 const models=table[provider]?.taskModels;
 if(models==null)return choice;
 return model&&models.includes(model)?choice:{enabled:false,reason:models.length?'不在执行可用清单':'设置里没有可用执行模型'};
}
export function taskModelError(model:string|null,tier?:string){return tier?`${tier} 的模型 ${model} 不在执行可用清单，请改选或到「任务台设置」设置里加入`:`${model??'默认模型'} 不在执行可用清单：请换档位，或请主持人在「任务台设置」设置里加入`;}
/** Human-facing provider name when the capability table has no label for it. */
export function providerDisplayName(provider:string){const known:Record<string,string>={claude:'Claude',codex:'Codex',devin:'Devin',kimi:'Kimi',grok:'Grok',swe:'SWE-2'};return known[provider]??provider.charAt(0).toUpperCase()+provider.slice(1);}
export function searchChoices<T extends {id:string;provider:string;title:string}>(rows:T[],search:string,role:'controller'|'task',table:ProviderPolicyTable){const q=search.trim().toLowerCase();return rows.filter(r=>!q||(r.title+' '+r.provider+' '+r.id).toLowerCase().includes(q)).map(r=>({...r,...(blockedGrokModel(r.id)||blockedGrokModel(r.title)?{enabled:false,reason:providerChoice('grok',role,table).reason}:providerChoice(r.provider,role,table))}));}
export function agentRoomEntry(state:RoomState,agentId:string,attentionCount=0){const c=state.controller;if(!c||state.closed)return null;if(c.agentId===agentId){const running=c.tasksRequired?(c.tasks??[]).filter(t=>t.status==='active').length:0;return {roomId:state.roomId,role:'controller' as const,lineId:null,label:attentionCount>0?`任务台 · ${attentionCount} 件等你`:running?`任务台 · ${running} 个任务进行中`:'任务台'};}const line=c.lines.find(l=>l.rounds.some(r=>r.agentId===agentId));return line?{roomId:state.roomId,role:'participant' as const,lineId:line.id,label:`任务台 · ${line.id}`}:null;}
