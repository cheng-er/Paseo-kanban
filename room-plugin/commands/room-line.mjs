import {CONTRACT_VERSION,PLUGIN_VERSION,assertContractVersion} from '../shared/version.ts';
import {TASK_ACTIONS,TASK_ACTION_ERROR,TASK_USAGE} from '../shared/core/tasks.ts';
import {ASK_USAGE,questionSpec} from '../shared/core/questions.ts';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// 0.15 任务台: what each task action takes as positional arguments, and which options it accepts.
const TASK_POSITIONAL={new:['title'],steps:['task'],goto:['task'],add:['task','title'],done:['task'],drop:['task'],ls:[],show:['task']};
const TASK_OPTIONS={new:['step','note'],steps:['step','note'],goto:['reason'],add:['after'],done:['skip-rest'],drop:['reason'],ls:[],show:[]};
const TASK_ONLY=['step','reason','after','skip-rest'];

export function parseArgs(argv) {
  try{return parseArgsInner(argv);}catch(error){if(argv[0]==='ask'&&!String(error.message).includes('正确写法：'))throw Error(`${error.message}。正确写法：${ASK_USAGE}`);throw error;}
}
function parseArgsInner(argv) {
  const command=argv[0];
  if(!['health','who','plan','task','ask','dispatch','rework','review','resume','restart','stop','done','abandon','status'].includes(command))throw Error('请选择派活命令：health / plan / task / ask / dispatch / rework / review / resume / restart / stop / done / abandon / status');
  const options={}, positional=[], steps=[],choices=[];
  for(let i=1;i<argv.length;i++){
    const a=argv[i];
    if(!a.startsWith('--')){positional.push(a);continue;}
    const key=a.slice(2);
    if(key==='fast'||key==='no-fast'){if(options.fast!==undefined&&options.fast!==(key==='fast'))throw Error('--fast 与 --no-fast 不能同时使用');options.fast=key==='fast';continue;}
    if(['new-session','json','skip-rest'].includes(key)){options[key]=true;continue;}
    if(!['room','brief','tier','workdir','title','note','commit','home','command-id','file','phase','timeout','model','thinking','step','reason','after','task','option','recommend'].includes(key))throw Error(`不认识的参数：${a}`);
    if(!argv[i+1]||argv[i+1].startsWith('--')){if(key==='note'){options.note='';continue;}throw Error(`缺少参数值：${a}`);}
    if(key==='step'){steps.push(argv[++i]);continue;}
    if(key==='option'){const raw=argv[++i],at=raw.indexOf('=');if(at<1)throw Error('选项要写成 A=<文字>');choices.push({key:raw.slice(0,at),text:raw.slice(at+1)});continue;}
    if(command==='ask'&&options[key]!==undefined)throw Error(`参数重复：${a}`);
    options[key]=argv[++i];
  }
  if(steps.length)options.step=true;
  if(command==='health'){
    if(positional.length||Object.keys(options).some(key=>!['json','timeout','home'].includes(key)))throw Error('health 只接受 --json 和 --timeout 秒');
    const timeout=Number(options.timeout??10);if(!Number.isFinite(timeout)||timeout<=0)throw Error('超时秒数必须为正数');
    return {command,line:null,roomId:null,options:{...options,timeout}};
  }
  if(command==='who'){if(positional.length||!options.workdir||Object.keys(options).some(k=>!['workdir','json','timeout','home'].includes(k)))throw Error('who 需要 --workdir，只接受 --json 和 --timeout');const timeout=Number(options.timeout??10);if(!Number.isFinite(timeout)||timeout<=0)throw Error('超时秒数必须为正数');return {command,line:null,roomId:null,options:{...options,timeout}};}
  if(['model','thinking','fast'].some(key=>options[key]!==undefined)&&!['dispatch','rework','restart','review'].includes(command))throw Error('--model / --thinking / --fast / --no-fast 只用于 dispatch / rework / restart / review');
  if(options.json||options.timeout!==undefined)throw Error('--json 和 --timeout 只用于 health');
  if(!options.room)throw Error('所有派活命令都必须带 --room');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.room))throw Error('房间编号不是有效 UUID，请复制房间记录中的编号');
  if(options['command-id']&&!/^[a-zA-Z0-9_-]{1,128}$/.test(options['command-id']))throw Error('命令编号格式不正确');
  if(command==='ask'){
    if(positional.length!==1||Object.keys(options).some(k=>!['room','home','command-id','recommend','task'].includes(k)))throw Error('ask 的参数不对');
    const spec=questionSpec(positional[0],choices,options.recommend,options.task??null);
    options.question=spec.question;options.choices=JSON.stringify(spec.options);return {command,line:null,roomId:options.room,options};
  }
  if(choices.length||options.recommend!==undefined)throw Error('--option 和 --recommend 只用于 ask');
  if(command==='task'){
    const action=positional.shift();
    if(!TASK_ACTIONS.includes(action))throw Error(TASK_ACTION_ERROR);
    const usage=`正确写法：${TASK_USAGE[action]}`,want=TASK_POSITIONAL[action];
    if(positional.length!==want.length||want.some(key=>options[key]!==undefined))throw Error(`task ${action} 的参数不对。${usage}`);
    const extra=Object.keys(options).find(key=>!['room','home','command-id',...TASK_OPTIONS[action]].includes(key));
    if(extra)throw Error(`--${extra} 不适用于 task ${action}。${usage}`);
    want.forEach((key,i)=>{options[key]=positional[i];});
    if(['new','steps'].includes(action)){if(!steps.length)throw Error(`至少要有 1 个阶段（每个阶段一个 --step）。${usage}`);options.steps=JSON.stringify(steps);delete options.step;}
    if(action==='drop'&&!options.reason?.trim())throw Error(`放弃任务要写一句原因。${usage}`);
    options['task-action']=action;
    return {command,line:null,roomId:options.room,options};
  }
  if(TASK_ONLY.some(key=>options[key]!==undefined))throw Error('参数不适用于这个命令');
  if(options.task!==undefined){
    if(!['dispatch','rework','review','restart'].includes(command))throw Error('参数不适用于这个命令');
    if(!/^T[1-9][0-9]{0,3}\.[1-9][0-9]{0,2}$/i.test(options.task))throw Error('--task 要写阶段编号，如 T3.2（用 task ls 查）');
  }
  if(command==='plan'){
    const action=positional.shift();
    if(!['set','enter'].includes(action))throw Error('最小版只支持 plan set / plan enter');
    options['plan-action']=action;
    if(action==='set'&&(!options.file||positional.length))throw Error('plan set 必须指定 --file');
    if(action==='enter'){
      if(positional.length!==1||options.phase)throw Error('plan enter 必须指定一个阶段数字');
      options.phase=positional.shift();
    }
  }
  if(options.phase!==undefined&&(!/^[1-9][0-9]*$/.test(options.phase)||Number(options.phase)>32))throw Error('阶段应为 1–32 的整数');
  if(options.file&&command!=='plan'||options.phase&& !['plan','dispatch'].includes(command))throw Error('参数不适用于这个命令');
  if(positional.length>1)throw Error('只能指定一条任务线');
  if(['rework','review','resume','restart','stop','done','abandon'].includes(command)&&!positional[0])throw Error('请指定任务线');
  if(['dispatch','rework','review'].includes(command)&&!options.brief)throw Error('请指定 --brief 任务单路径');
  if(command==='dispatch'&&(!options.tier||!options.workdir||!options.title))throw Error('派活必须指定 --tier、--workdir 和 --title');
  for (const key of ['workdir','brief']) if (typeof options[key] === 'string' && (!path.isAbsolute(options[key]) || process.platform === 'win32' && !path.parse(options[key]).root.replaceAll('/','\\').startsWith('\\\\') && !/^[a-z]:[\\/]/i.test(options[key]))) throw Error(`--${key} 必须使用绝对路径`);
  return {command,line:positional[0]??null,roomId:options.room,options};
}

export async function execute(argv,{env=process.env,invoke,onRequest=()=>{}}={}){
  const parsed=parseArgs(argv);
  if(parsed.command==='health'){
    let timer;
    try{
      const health=await Promise.race([Promise.resolve().then(()=>invoke({command:'health',contractVersion:CONTRACT_VERSION})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('任务台后台查询超时')),parsed.options.timeout*1000);})]);
      assertContractVersion(health.contractVersion);
      if(health.pluginVersion!==PLUGIN_VERSION||health.workerStatus!=='connected'||!health.controller?.ready)throw Error('任务台后台尚未正常在线');
      return {ok:true,contractVersion:CONTRACT_VERSION,pluginVersion:PLUGIN_VERSION,worker:'online'};
    }finally{clearTimeout(timer);}
  }
  if(parsed.command==='who'){let timer;try{const result=await Promise.race([Promise.resolve().then(()=>invoke({command:'who',contractVersion:CONTRACT_VERSION,workdir:path.resolve(parsed.options.workdir)})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('目录查询超时，未核对')),parsed.options.timeout*1000);})]);if(result?.ok!==true||!Array.isArray(result.overlaps)||typeof result.queriedAt!=='string'||typeof result.realPath!=='string')throw Error('目录查询结果未核对');return result;}finally{clearTimeout(timer);}}
  if(parsed.command==='plan'&&parsed.options['plan-action']==='set'){
    const file=path.resolve(process.cwd(),parsed.options.file);
    if(fs.statSync(file).size>65536)throw Error('计划文件不能超过 64 KiB');
    const definition=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    const {parsePlan}=await import('../shared/core/execution-plan.ts');
    parsed.options.definition=JSON.stringify(parsePlan(definition));delete parsed.options.file;
  }
  for (const key of ['workdir','brief']) if (typeof parsed.options[key] === 'string') {
    parsed.options[key] = path.resolve(parsed.options[key]);
  }
  const requestId=parsed.command!=='status'&&parsed.options['command-id']||`line-${randomUUID()}`;
  const input={contractVersion:CONTRACT_VERSION,requestId,roomId:parsed.roomId,command:parsed.command,line:parsed.line,options:parsed.options,callerId:env.PASEO_AGENT_ID||null,...(parsed.command==='status'&&parsed.options['command-id']?{queryId:parsed.options['command-id']}:{})};
  onRequest(input);
  let todo;
  try{
    const result=await invoke(input);
    todo=result.todo;
    if(!result.ok)throw Error([result.error||'派活命令被拒绝',result.todo].filter(Boolean).join('\n'));
    return result;
  }catch(e){
    const reason=e instanceof Error?e.message:String(e);
    if(/Plugin stopped|Plugin process exited|Plugin.*not loaded/i.test(reason))throw Error([`插件正在重载，请稍后重试；命令编号 ${requestId}`,todo].filter(Boolean).join('\n'));
    if(/timed?\s*out|timeout|结果未确认|disconnected|connection.*closed/i.test(reason))throw Error([`结果未确认；命令编号 ${requestId}；请用 status --room ${parsed.roomId} --command-id ${requestId} 查询，重试原命令时沿用 --command-id ${requestId}`,todo].filter(Boolean).join('\n'));
    throw e;
  }
}

export async function main(argv=process.argv.slice(2)){
 let raw;
 try{
  const args=[...argv];
  // Generated launchers derive this home from their own location, never from cwd.
  const at=args.indexOf('--home');
  if(at<0||!args[at+1])throw Error('请用 node 调用插件生成的 room-line.mjs');
  const home=path.resolve(args[at+1]);args.splice(at,2);
  parseArgs(args); // Refuse malformed commands before any connection.
  const config=JSON.parse(fs.readFileSync(path.join(home,'config.json'),'utf8').replace(/^\uFEFF/,''));
  if(!config.daemon?.listen)throw Error('Paseo 配置没有监听地址');
  const {DaemonClient}=await import('../node_modules/@getpaseo/client/dist/daemon-client.js');
  raw=new DaemonClient({url:`ws://${config.daemon.listen}/ws`,clientId:`room-line-${process.pid}`,clientType:'cli',reconnect:{enabled:false}});
  // Persist the caller's number before connect; failures cannot lose the retry identity.
  const receiptDir=path.join(home,'discussion-room','commands');
  let receipt;
  const result=await execute(args,{onRequest:input=>{
    fs.mkdirSync(receiptDir,{recursive:true});receipt=path.join(receiptDir,input.requestId+'.json');
    fs.writeFileSync(receipt,JSON.stringify({commandId:input.requestId,roomId:input.roomId,command:input.command,status:'unconfirmed'})+'\n','utf8');
  },invoke:async input=>{await raw.connect();const health=await raw.invokePluginRpc('discussion-room','room.health',{});if(input.command==='health')return health;assertContractVersion(health.contractVersion);if(input.command==='who')return raw.invokePluginRpc('discussion-room','room.who',{contractVersion:CONTRACT_VERSION,workdir:input.workdir});return raw.invokePluginRpc('discussion-room','room.line',input);}});
  if(receipt)fs.writeFileSync(receipt,JSON.stringify(result)+'\n','utf8');
  process.stdout.write(JSON.stringify(result)+'\n');if(result.overlaps?.length)process.exitCode=3;
 }catch(e){process.stderr.write((e instanceof Error?e.message:String(e))+'\n');process.exitCode=1;}
 finally{if(raw)await raw.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();
