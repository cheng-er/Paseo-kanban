// O08: per-heartbeat maxima for the two background costs that can block the worker. The heartbeat
// drains them, so each line reports the worst scan and ledger write of the last period and resets.
let scanMaxMs=0,ledgerMaxMs=0;
let host:Record<string,number>={};
const totals:Record<string,number>={};
const wireNames:Record<string,string>={fetch_agents_request:'agents.list',fetch_workspaces_request:'workspaces.list',list_available_providers_request:'providers.listAvailable',list_provider_modes_request:'providers.listModes',list_provider_models_request:'providers.listModels',get_daemon_config_request:'getDaemonConfig',send_agent_message_request:'send'};
export function recordHost(type:string):void{type=wireNames[type]??type;host[type]=(host[type]??0)+1;totals[type]=(totals[type]??0)+1;}
export function hostCallCounts():Record<string,number>{return {...totals};}
// 0.19 perf: count wire requests once, including pagination and retries, rather than SDK wrappers.
export function instrumentHostRequests(raw:object):void{
 const client=raw as {sendJsonMessage:(envelope:string,type:string,message:unknown)=>void},send=client.sendJsonMessage.bind(raw);
 client.sendJsonMessage=(envelope,type,message)=>{
  if(envelope==='session'){
   const body=(message as {message?:{method?:string}})?.message;
   const name=type==='plugin.rpc.invoke.request'?body?.method??type:type.replace(/\.request$/,'').replace(/^agent\.list$/,'agents.list').replace(/^workspace\.list$/,'workspaces.list');
   recordHost(name);
  }
  return send(envelope,type,message);
 };
}
export function startEventLoopProbe(log:(line:string)=>void,now=()=>performance.now()){
 let expected=now()+1000,last=-Infinity;
 const sample=()=>{const at=now(),lag=at-expected;expected=at+1000;if(lag>200&&at-last>=60000){last=at;log(`event loop lagMs=${Math.round(lag)}`);}};
 const timer=setInterval(sample,1000);timer.unref();
 return {sample,stop:()=>clearInterval(timer)};
}
export function recordScan(ms:number):void{if(Number.isFinite(ms)&&ms>scanMaxMs)scanMaxMs=ms;}
export function recordLedger(ms:number):void{if(Number.isFinite(ms)&&ms>ledgerMaxMs)ledgerMaxMs=ms;}
export function heartbeatMetricsText():string{const text=`scanMaxMs=${Math.round(scanMaxMs)} ledgerMaxMs=${Math.round(ledgerMaxMs)} host=${JSON.stringify(host)}`;scanMaxMs=0;ledgerMaxMs=0;host={};return text;}
