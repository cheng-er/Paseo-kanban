export interface ControllerSilence {agentId:string;since:string;lastActivity:string|null;turnId:string|null;episode:string;reason:'busy'|'offline'|'error'}
export function silenceCandidate(input:{agentId:string;live:boolean;status:string;turnId?:string|null;startedAt?:string|null;observedSince?:string|null;lastActivity?:string|null;queued:number;minutes:number;now:number}):ControllerSilence|null{
 const unavailable=!input.live||input.status==='closed'||input.status==='error',reason=input.status==='error'?'error':unavailable?'offline':'busy';
 const since=input.startedAt??input.observedSince;if(!since||!Number.isFinite(Date.parse(since)))return null;
 const last=Math.max(Date.parse(since),input.lastActivity?Date.parse(input.lastActivity):0),age=input.now-last;
 if(!unavailable&&(input.status!=='running'||!input.queued||age<input.minutes*60000))return null;
 return {agentId:input.agentId,since:new Date(last).toISOString(),lastActivity:input.lastActivity??null,turnId:input.turnId??null,reason,episode:input.agentId+'|'+reason+'|'+(input.turnId??since)+'|'+last};
}
export function silenceMessage(s:ControllerSilence,queued:number,now:number):string {return `总控 ${Math.max(0,Math.floor((now-Date.parse(s.since))/60000))} 分钟没应答，有 ${queued} 条回报在排队`;}
export const RESTART_WARNING='重启会丢掉总控写到一半的回复，任务线不受影响';
