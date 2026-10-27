import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFileSync,fork,type ChildProcess,type ForkOptions} from 'node:child_process';
import type {PluginServerContext} from '@getpaseo/plugin/server';
import {PROVIDER_PROTOCOL_VERSION,negotiateProviderCapabilities,type ProviderConnection,type ProviderEvent,type ProviderInput,type ProviderSessionConfig,type ProviderPermissionResponse} from '@getpaseo/plugin/server/provider';

export const TEST_HOME='D:\\CCSwitch\\RemoteAgent\\room-0.13-test\\paseo-home';
const WORK_ROOT='D:\\work\\_room-test\\fake-e2e';
const MARKER='room-fake-provider-v1';
const capabilities=['prompt.message','session.configure','session.list','session.persistence','session.archive','session.unarchive','permission'] as const;
const models=[{id:'roomfake-model',label:'无模型 · 确定性脚本',isDefault:true}];
const modes=[{id:'bypass',label:'测试模式',isUnattended:true}];
type PromptInput=Extract<ProviderInput,{type:'session.prompt'}>;
type Session={config:ProviderSessionConfig;turn?:{id:string;abort:AbortController};permission?:{id:string;resolve:(response:ProviderPermissionResponse)=>void}};

function normalized(value:string){return path.win32.resolve(value).replace(/[\\/]+$/,'').toLowerCase();}
export function gateReason(home=process.env.PASEO_HOME):string|null {
  if(!home||normalized(home)!==normalized(TEST_HOME))return 'PASEO_HOME 不是 7019 测试 home';
  try{if(fs.readFileSync(path.join(home,'.room-fake-provider'),'utf8').trim()!==MARKER)return '安全标记内容不符';}
  catch{return '安全标记不可读取';}
  return null;
}
function assertWorkdir(cwd:string){
  const root=normalized(WORK_ROOT),real=normalized(fs.realpathSync.native(cwd));
  if(!real.startsWith(root+'\\'))throw Error('假智能体只在 '+WORK_ROOT+' 的子目录写结果');
}
function git(cwd:string,args:string[]){return execFileSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0'}}).trim();}
function excludeReport(cwd:string,name:string){
  if(normalized(git(cwd,['rev-parse','--show-toplevel']))!==normalized(fs.realpathSync.native(cwd)))throw Error('结果目录必须是独立 Git 仓库根目录');
  // 本地排除报告，避免终验写报告本身改变被核对的 Git 状态。
  const exclude=path.resolve(cwd,git(cwd,['rev-parse','--git-path','info/exclude']));
  const prior=fs.existsSync(exclude)?fs.readFileSync(exclude,'utf8'):'';
  if(!prior.split(/\r?\n/).includes('/'+name))fs.appendFileSync(exclude,(prior.endsWith('\n')?'':'\n')+'/'+name+'\n');
}
function writeResult(cwd:string,kind:'deliver'|'review',arg:string,text:string){
  assertWorkdir(cwd);
  const head=git(cwd,['rev-parse','--verify','HEAD']);
  const dirty=!!git(cwd,['status','--porcelain=v1','--untracked-files=all']);
  const name=kind==='deliver'?'DELIVERY.md':'REVIEW.md';
  excludeReport(cwd,name);
  if(kind==='deliver'){
    if(!/^-?\d+$/.test(arg)||!Number.isSafeInteger(Number(arg)))throw Error('deliver 需要整数退出码');
    fs.writeFileSync(path.join(cwd,name),'# 假智能体交付\n\n## 回报\n确定性测试交付；未调用模型。\n\n自检退出码: '+arg+'\n','utf8');
  }else{
    if(!['通过','不通过'].includes(arg))throw Error('review 需要 通过 或 不通过');
    const line=/验收对象[：:]\s*(L\d+)\s*@/.exec(text)?.[1];
    if(!line)throw Error('消息缺少任务台追加的验收线号');
    fs.writeFileSync(path.join(cwd,name),`验收对象：${line} @ ${head}，git status ${dirty?'不干净':'干净'}\n\n## 回报\n假终验已核 HEAD 与状态，仅验证任务台流程；未重跑产品用例，未调用模型。\n\n结论: ${arg}\n`,'utf8');
  }
}
function promptText(input:PromptInput){return input.prompt.input.type==='message'?input.prompt.input.content.filter(p=>p.type==='text').map(p=>p.text).join('\n'):'';}
function wait(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{
  if(signal.aborted){reject(Error('回合已中断'));return;}
  const abort=()=>{clearTimeout(timer);reject(Error('回合已中断'));};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
  signal.addEventListener('abort',abort,{once:true});
});}

export function createEngine(offered:readonly string[]):ProviderConnection {
  const negotiated=negotiateProviderCapabilities(offered,capabilities),sessions=new Map<string,Session>();
  const listeners=new Set<(event:ProviderEvent)=>void>();
  const emit=(event:ProviderEvent)=>{for(const listener of listeners)listener(event);};
  const timeline=(sessionId:string,text:string)=>emit({type:'timeline.item',sessionId,timestamp:new Date().toISOString(),item:{id:randomUUID(),type:'assistant_message',text}});
  const configuration=(sessionId:string,s:Session)=>emit({type:'session.config',sessionId,config:{model:s.config.model??'roomfake-model',mode:s.config.mode??'bypass',...(s.config.thinkingOption?{thinkingOption:s.config.thinkingOption}:{}),models,modes,thinkingOptions:[],settings:[]}});
  const cancel=(s:Session)=>{s.turn?.abort.abort();s.permission?.resolve({behavior:'deny',interrupt:true});};
  async function run(input:PromptInput,s:Session,turn:NonNullable<Session['turn']>,text:string){
    try{
      // 让宿主先处理 prompt_result 和派活回执，再产生结束事件。
      await wait(150,turn.abort.signal);
      const instructions=text.split(/\r?\n/).filter(line=>line.startsWith('FAKE:')).map(line=>line.slice(5).trim());
      if(!instructions.length)timeline(input.sessionId,'收到');
      for(const instruction of instructions){
        if(turn.abort.signal.aborted)throw Error('回合已中断');
        const [command,...rest]=instruction.split(/\s+/),arg=rest.join(' ');
        if(command==='say')timeline(input.sessionId,arg);
        else if(command==='sleep'){
          const seconds=Number(arg);if(!arg||!Number.isFinite(seconds)||seconds<0||seconds>600)throw Error('sleep 需要 0–600 秒');
          await wait(seconds*1000,turn.abort.signal);
        }else if(command==='deliver'||command==='review'){
          writeResult(s.config.cwd,command,arg,text);timeline(input.sessionId,command==='deliver'?'交付文件已写入':'终验文件已写入');
        }else if(command==='permission'){
          const id=randomUUID();
          const response=await new Promise<ProviderPermissionResponse>(resolve=>{
            s.permission={id,resolve};
            emit({type:'session.permission',sessionId:input.sessionId,request:{id,name:'roomfake.permission',kind:'tool',title:'假智能体测试批准',description:'仅控制确定性脚本继续，不运行外部工具。',actions:[{id:'allow',label:'批准',behavior:'allow'},{id:'deny',label:'拒绝',behavior:'deny'}]}});
          });
          s.permission=undefined;
          emit({type:'session.permission_resolved',sessionId:input.sessionId,permissionId:id});
          if(response.behavior==='deny'){timeline(input.sessionId,'主持人拒绝，后续指令未执行');break;}
        }else if(command==='crash')throw Error('FAKE: crash（预期的测试错误）');
        else throw Error('未知 FAKE 指令：'+instruction);
      }
      emit({type:'session.turn',sessionId:input.sessionId,turnId:turn.id,state:turn.abort.signal.aborted?'canceled':'completed'});
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      if(!turn.abort.signal.aborted)emit({type:'timeline.item',sessionId:input.sessionId,item:{type:'error',id:randomUUID(),message}});
      emit({type:'session.turn',sessionId:input.sessionId,turnId:turn.id,state:turn.abort.signal.aborted?'canceled':'failed',...(turn.abort.signal.aborted?{}:{error:{message,code:'ROOMFAKE_ERROR'}})});
    }finally{if(s.turn===turn)s.turn=undefined;}
  }
  return {
    version:PROVIDER_PROTOCOL_VERSION,capabilities:negotiated,
    async send(input){
      try{
        if(input.type==='catalog')emit({type:'catalog',requestId:input.requestId,catalog:{models,modes,defaultModel:'roomfake-model',defaultMode:'bypass'}});
        else if(input.type==='sessions')emit({type:'sessions',requestId:input.requestId,sessions:[]});
        else if(input.type==='session.open'){
          const s:Session={config:input.config};sessions.set(input.sessionId,s);
          emit({type:'session.opened',requestId:input.requestId,sessionId:input.sessionId,capabilities:negotiated,restoration:'core',cwd:s.config.cwd,title:s.config.title,persistence:input.persistence??{version:1,data:{fakeSessionId:randomUUID()}}});
          configuration(input.sessionId,s);
          emit({type:'session.ready',requestId:input.requestId,sessionId:input.sessionId});
        }else if(input.type==='session.archive'||input.type==='session.unarchive')emit({type:'request.completed',requestId:input.requestId});
        else{
          const s=sessions.get(input.sessionId);if(!s)throw Error('假会话未打开');
          if(input.type==='session.prompt'){
            if(s.turn){emit({type:'session.prompt_result',sessionId:input.sessionId,clientMessageId:input.prompt.clientMessageId,result:{type:'failed',error:{message:'假回合仍在运行'}}});return;}
            const turn={id:randomUUID(),abort:new AbortController()},text=promptText(input);s.turn=turn;
            emit({type:'session.prompt_result',sessionId:input.sessionId,clientMessageId:input.prompt.clientMessageId,result:{type:'turn',turnId:turn.id}});
            emit({type:'session.turn',sessionId:input.sessionId,turnId:turn.id,state:'started'});
            emit({type:'timeline.item',sessionId:input.sessionId,timestamp:new Date().toISOString(),item:{type:'user_message',id:randomUUID(),clientMessageId:input.prompt.clientMessageId,text}});
            void run(input,s,turn,text);
          }else if(input.type==='session.permission'){
            if(s.permission?.id!==input.permissionId)throw Error('权限请求不存在');
            s.permission.resolve(input.response);
          }else if(input.type==='session.configure'){
            s.config={...s.config,...(input.changes.model!==undefined?{model:input.changes.model??undefined}:{}),...(input.changes.mode!==undefined?{mode:input.changes.mode??undefined}:{}),...(input.changes.thinkingOption!==undefined?{thinkingOption:input.changes.thinkingOption??undefined}:{}),...(input.changes.settings?{settings:input.changes.settings}:{})};
            configuration(input.sessionId,s);emit({type:'request.completed',requestId:input.requestId});
          }else if(input.type==='session.interrupt'){cancel(s);emit({type:'request.completed',requestId:input.requestId});}
          else if(input.type==='session.close'){cancel(s);sessions.delete(input.sessionId);emit({type:'session.closed',sessionId:input.sessionId});emit({type:'request.completed',requestId:input.requestId});}
          else if(input.type==='session.revert')throw Error('假智能体不支持回退');
        }
      }catch(error){
        const message=error instanceof Error?error.message:String(error);
        if('requestId' in input)emit({type:'request.failed',requestId:input.requestId,error:{message}});
        else if(input.type==='session.prompt')emit({type:'session.prompt_result',sessionId:input.sessionId,clientMessageId:input.prompt.clientMessageId,result:{type:'failed',error:{message}}});
        else throw error;
      }
    },
    onEvent(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
    async close(){for(const s of sessions.values())cancel(s);sessions.clear();listeners.clear();},
  };
}

export function createConnection(offered:readonly string[]):ProviderConnection {
  const control=createEngine(offered),listeners=new Set<(event:ProviderEvent)=>void>(),workers=new Map<string,ChildProcess>();
  const emit=(event:ProviderEvent)=>{for(const listener of listeners)listener(event);};
  control.onEvent(emit);
  // 0.16.0 fix: bundled plugins resolve worker files from their configured source directory.
  const source=typeof import.meta.url==='string'?path.dirname(fileURLToPath(import.meta.url)):null;
  const configured=source&&fs.existsSync(path.join(source,'runtime.mjs'))?source:JSON.parse(fs.readFileSync(path.join(process.env.PASEO_HOME!,'config.json'),'utf8')).plugins?.['room-fake-provider']?.path;
  if(!configured)throw Error('假智能体源目录未配置');
  const runtime=path.join(configured,'runtime.mjs');
  return {
    version:control.version,capabilities:control.capabilities,
    async send(input){
      if(input.type==='catalog'||input.type==='sessions'||input.type==='session.archive'||input.type==='session.unarchive'){await control.send(input);return;}
      try{
        if(input.type==='session.open'){
          if(workers.has(input.sessionId))throw Error('假会话已经打开');
          // 回合实际在独立的无模型进程执行；沿用宿主会话环境，让进程归属可被正常核对。
          const options:ForkOptions&{windowsHide:boolean}={cwd:input.config.cwd,env:{...process.env,...input.config.env,ELECTRON_RUN_AS_NODE:'1'},execArgv:[],windowsHide:true,stdio:['ignore','ignore','pipe','ipc']};
          const child=fork(runtime,[],options);
          workers.set(input.sessionId,child);let stderr='';
          child.stderr?.on('data',chunk=>{stderr=(stderr+String(chunk)).slice(-4000);});
          const failed=(message:string)=>{if(workers.get(input.sessionId)!==child)return;workers.delete(input.sessionId);emit({type:'session.runtime_failed',sessionId:input.sessionId,error:{message}});};
          child.on('message',message=>{
            const event=message as ProviderEvent;emit(event);
            if(event.type==='session.closed')workers.delete(input.sessionId);
          });
          child.on('error',error=>failed(error.message));
          child.on('exit',(code,signal)=>failed(`假运行进程提前退出 ${code}/${signal}${stderr?'：'+stderr:''}`));
        }
        const child=workers.get(input.sessionId);if(!child?.connected)throw Error('假会话进程未连接');
        await new Promise<void>((resolve,reject)=>child.send(input,error=>error?reject(error):resolve()));
      }catch(error){
        const message=error instanceof Error?error.message:String(error);
        if('requestId' in input)emit({type:'request.failed',requestId:input.requestId,error:{message}});
        else if(input.type==='session.prompt')emit({type:'session.prompt_result',sessionId:input.sessionId,clientMessageId:input.prompt.clientMessageId,result:{type:'failed',error:{message}}});
        else throw error;
      }
    },
    onEvent(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
    async close(){
      const children=[...workers.values()];workers.clear();
      await Promise.all(children.map(child=>new Promise<void>(resolve=>{
        if(child.exitCode!==null){resolve();return;}
        const timer=setTimeout(()=>child.kill(),2000);child.once('exit',()=>{clearTimeout(timer);resolve();});
        if(child.connected)child.disconnect();else child.kill();
      })));
      await control.close();listeners.clear();
    },
  };
}

export default function contribute(server:PluginServerContext){
  const reason=gateReason();
  if(reason){console.log('[roomfake] 未注册：'+reason);return()=>{};}
  server.registerProvider({id:'roomfake',label:'任务台测试假智能体',async connect(request){
    const reason=gateReason();if(reason)throw Error(reason);
    if(!request.versions.includes(PROVIDER_PROTOCOL_VERSION))throw Error('roomfake 需要 provider 协议 1');
    return createConnection(request.capabilities);
  }});
  return()=>{};
}
