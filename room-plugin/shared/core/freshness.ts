/** Completed end-to-end requests, never ledger timestamps. Object factories
 * avoid class construction in the official mobile plugin evaluator. */
export function createFreshness(){
 let verified:number|null=null,foreground=true;
 return {verify(now:number){verified=now;foreground=true;},suspend(){foreground=false;},
  get(now:number){const age=verified===null?Infinity:Math.max(0,now-verified);return {age,stale:!foreground||age>30_000,label:age<=30_000&&foreground?'刚刚核对过':Number.isFinite(age)?`${Math.max(1,Math.floor(age/60_000))} 分钟没核对上`:'尚未核对上'};}};
}
/** One physical request at a time, including after a client deadline expires. */
export function createVerifiedPoll<T>(fetch:()=>Promise<T>,clock:()=>number,changed:()=>void,timeout=15000,canVerify:()=>boolean=()=>true){
 let request:Promise<void>|null=null,started:number|null=null,expired=false,generation=0;
 const poll={freshness:createFreshness(),data:null as T|null,error:null as string|null,failures:0,slow:false,
  suspend(){generation++;poll.freshness.suspend();changed();},
  tick(){poll.slow=started!==null&&clock()-started>3000;if(started!==null&&clock()-started>timeout){poll.error='核对请求超时，正在等待重试…';if(!expired){expired=true;poll.failures++;}}changed();},
  refresh():Promise<void>{if(request)return request;const begin=clock(),epoch=generation;started=begin;expired=false;poll.slow=false;
   request=Promise.resolve().then(fetch).then(value=>{if(epoch!==generation)return;if(clock()-begin>timeout){poll.error='核对请求超时，正在等待重试…';if(!expired)poll.failures++;return;}poll.data=value;poll.error=null;poll.failures=0;if(canVerify())poll.freshness.verify(clock());else poll.freshness.suspend();},e=>{if(epoch!==generation)return;if(!expired)poll.failures++;poll.error=e instanceof Error?e.message:String(e);}).finally(()=>{started=null;request=null;poll.slow=false;changed();});return request;},
 };return poll;
}
// Keep the existing pure-core API; these constructor functions emit no classes.
export const Freshness=createFreshness as unknown as {new():ReturnType<typeof createFreshness>};
export type VerifiedPoll<T>=ReturnType<typeof createVerifiedPoll<T>>;
export const VerifiedPoll=createVerifiedPoll as unknown as {new<T>(fetch:()=>Promise<T>,clock:()=>number,changed:()=>void,timeout?:number):VerifiedPoll<T>};
