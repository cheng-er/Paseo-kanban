export type HostConnectivity='unknown'|'online'|'offline';
export function connectionExplanation(failures:number,host:HostConnectivity):string|null{
 if(failures<2)return null;
 return host==='online'?'任务台后台停了，正在等看门狗处理；也可以在电脑上重载插件':host==='offline'?'和 Paseo 断开，正在重连…':'正在核对 Paseo 连接…';
}
/** Independent native RPC, never plugin health used to prove the host is online. */
export function createHostProbe(probe:()=>Promise<unknown>,clock:()=>number,changed:()=>void,timeout=3000){
 let current:Promise<void>|null=null,started:number|null=null,expired=false;
 const result={status:'unknown' as HostConnectivity,tick(){if(started!==null&&clock()-started>timeout&&!expired){expired=true;result.status='offline';changed();}},refresh(){if(current)return current;started=clock();expired=false;current=Promise.resolve().then(probe).then(()=>{if(!expired)result.status='online';},()=>{result.status='offline';}).finally(()=>{current=null;started=null;changed();});return current;}};return result;
}
