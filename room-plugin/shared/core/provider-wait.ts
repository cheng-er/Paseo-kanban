export interface ProviderWait {kind:'quota'|'retry';retryAt:number|null;source:string;detail:string}
const quota=/rate[ _-]?limit|usage[ _-]?limit|quota.{0,30}(?:exceed|exhaust)|额度(?:不足|用完|耗尽|已用完)|限流/i;
/** Only host error/status records are eligible. Assistant/tool output cannot claim quota. */
export function providerWaitSignal(value:unknown,at:number):ProviderWait|null|undefined{
 if(!value||typeof value!=='object')return undefined;const e=value as Record<string,unknown>;
 if(e.type==='timeline')return providerWaitSignal(e.item,at);
 if(e.type==='tool_call'&&e.name==='omp_auto_retry'&&e.metadata&&typeof e.metadata==='object'){
  const m=e.metadata as Record<string,unknown>;if(m.source==='omp_auto_retry_end')return null;
  if(m.source==='omp_auto_retry_start'&&e.status==='running'){const delay=typeof m.delayMs==='number'&&Number.isFinite(m.delayMs)&&m.delayMs>=0?m.delayMs:null,detail=e.detail&&typeof e.detail==='object'?String((e.detail as Record<string,unknown>).text??''):'';return {kind:quota.test(detail)?'quota':'retry',retryAt:delay===null?null:at+delay,source:'host omp_auto_retry_start',detail:detail.slice(0,500)};}
 }
 const text=e.type==='error'?e.message:e.type==='turn_failed'?e.error:undefined;
 if(typeof text!=='string')return undefined;
 if(/^Provider retry \(attempt \d+\)/.test(text))return {kind:quota.test(text)?'quota':'retry',retryAt:null,source:'host provider retry',detail:text.slice(0,500)};
 if(quota.test(text))return {kind:'quota',retryAt:null,source:'host error',detail:text.slice(0,500)};
 return undefined;
}
export function providerWaitLabel(wait:ProviderWait,now:number):string{const base=wait.kind==='quota'?'等额度':'重试中';return wait.retryAt!==null&&wait.retryAt>now?base+' · 约 '+Math.ceil((wait.retryAt-now)/60000)+' 分钟后重试':base;}
