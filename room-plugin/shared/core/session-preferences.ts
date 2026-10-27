export interface SessionPreferences extends Record<string,unknown> {
 taskName:string;controllerName:string;busyMinutes:number;
 /** 0.15 任务台: a stage that has not moved for this many minutes turns yellow. */
 stuckMinutes:number;
 archive:{review:boolean;implementation:boolean;replaced:boolean;controller:boolean};
}
export const SESSION_DEFAULTS:SessionPreferences={taskName:'{房间} · {线号} {标题} · {角色} · {谁}',controllerName:'{房间} · 总控',busyMinutes:10,stuckMinutes:45,archive:{review:true,implementation:true,replaced:true,controller:true}};
export type NameValues=Record<'房间'|'线号'|'标题'|'角色'|'谁'|'轮'|'日期',string>;
type Token={text:string}|{key:keyof NameValues};
function tokens(template:string):Token[]{const out:Token[]=[];let text='';const flush=()=>{if(text){out.push({text});text='';}};for(let i=0;i<template.length;){if(template.slice(i,i+2)==='{{'){text+='{';i+=2;continue;}if(template.slice(i,i+2)==='}}'){text+='}';i+=2;continue;}if(template[i]==='{'){flush();const end=template.indexOf('}',i+1);if(end<0)throw Error('起名模板括号不成对');const key=template.slice(i+1,end);if(!['房间','线号','标题','角色','谁','轮','日期'].includes(key))throw Error('起名模板不支持变量：'+key);out.push({key:key as keyof NameValues});i=end+1;}else{if(template[i]==='}')throw Error('起名模板括号不成对');text+=template[i++];}}flush();return out;}
export function renderSessionName(template:string,values:NameValues):string{
 const ts=tokens(template),fixed=ts.reduce((n,t)=>n+('text'in t?Array.from(t.text).length:t.key==='标题'?0:Array.from(values[t.key]).length),0),count=ts.filter(t=>'key'in t&&t.key==='标题').length;
 if(fixed>60)throw Error('标题以外的名字超过 60 字');let title=Array.from(values['标题']);if(count&&title.length*count+fixed>60){const available=Math.floor((60-fixed)/count);if(available<1)throw Error('模板没有空间容纳标题省略号');title=[...title.slice(0,available-1),'…'];}
 return ts.map(t=>'text'in t?t.text:t.key==='标题'?title.join(''):values[t.key]).join('');
}
export function validateSessionPreferences(raw:unknown):SessionPreferences{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('会话管理设置损坏');const p=raw as SessionPreferences;
 if(typeof p.taskName!=='string'||typeof p.controllerName!=='string'||!Number.isInteger(p.busyMinutes)||p.busyMinutes<1||p.busyMinutes>1440||!p.archive||['review','implementation','replaced','controller'].some(k=>typeof p.archive[k as keyof typeof p.archive]!=='boolean'))throw Error('会话管理设置无效');
 // 0.15: settings saved before 0.15 have no stuckMinutes; they read as the default.
 if(p.stuckMinutes!==undefined&&(!Number.isInteger(p.stuckMinutes)||p.stuckMinutes<5||p.stuckMinutes>1440))throw Error('会话管理设置无效');
 const copy={...p,stuckMinutes:p.stuckMinutes??SESSION_DEFAULTS.stuckMinutes,taskName:p.taskName.trim()?p.taskName:SESSION_DEFAULTS.taskName,controllerName:p.controllerName.trim()?p.controllerName:SESSION_DEFAULTS.controllerName,archive:{...p.archive}};
 const values:NameValues={房间:'房间',线号:'L1',标题:'标题',角色:'实施',谁:'档位',轮:'1',日期:'10-07'};renderSessionName(copy.taskName,values);renderSessionName(copy.controllerName,values);return copy;
}
export function shanghaiDate(now:number):string{return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'}).format(now).split('/').reverse().join('-');}
