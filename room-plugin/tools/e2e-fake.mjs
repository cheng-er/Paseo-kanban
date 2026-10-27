// Only the isolated 7019 host: no model SDK, AI CLI, or network package installation.
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const HOME='D:\\CCSwitch\\RemoteAgent\\room-0.13-test\\paseo-home';
const URL='ws://127.0.0.1:7019/ws';
const W=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT='D:\\work\\_room-test\\fake-e2e';
const OUT=path.resolve(process.env.ROOM_E2E_OUT||path.join(ROOT,'out'));
const normalized=value=>path.win32.resolve(value).replace(/[\\/]+$/,'').toLowerCase();
if(!process.env.PASEO_HOME||normalized(process.env.PASEO_HOME)!==normalized(HOME))throw Error('PASEO_HOME 必须是 '+HOME);
if(JSON.parse(fs.readFileSync(path.join(W,'package.json'),'utf8')).name!=='discussion-room')throw Error('脚本必须来自 discussion-room 仓库');
const {connect,rpc,daemonUrl,sleep}=await import('./lib.mjs');
if(daemonUrl()!==URL)throw Error('拒绝连接：目标必须是 '+URL);
if(fs.readFileSync(path.join(HOME,'.room-fake-provider'),'utf8').trim()!=='room-fake-provider-v1')throw Error('缺少正确的测试标记');

if(['--isolate-providers','--restore-providers'].includes(process.argv[2])){
  // This configuration exception is explicitly authorized only for the guarded 7019 connection.
  fs.mkdirSync(OUT,{recursive:true});
  const file=path.join(OUT,'provider-enablement.json'),restore=process.argv[2]==='--restore-providers';
  let raw;const end=Date.now()+25000;
  while(!raw){try{raw=await connect('roomfake-provider-isolation');}catch(error){if(Date.now()>=end)throw error;await sleep(250);}}
  try{
    const {config}=await raw.getDaemonConfig();
    const state=Object.fromEntries(Object.entries(config.providers??{}).filter(([id])=>id!=='roomfake').map(([id,provider])=>[id,{enabled:provider.enabled}]));
    let snapshot;
    if(restore){
      snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
      if(snapshot.url!==URL||snapshot.home!==HOME||!['saved','isolated'].includes(snapshot.status))throw Error('恢复快照目标或状态不符');
    }else{
      if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).status!=='restored')throw Error('已有未恢复快照，拒绝覆盖原值');
      if(!['claude','codex','devin'].every(id=>typeof state[id]?.enabled==='boolean')||!Object.values(state).every(v=>typeof v.enabled==='boolean'))throw Error('宿主未提供完整的布尔启用状态');
      snapshot={url:URL,home:HOME,savedAt:new Date().toISOString(),status:'saved',original:state};
      fs.writeFileSync(file,JSON.stringify(snapshot,null,2)+'\n','utf8');
    }
    const patch=restore?snapshot.original:Object.fromEntries(Object.keys(state).map(id=>[id,{enabled:false}]));
    if(normalized(process.env.PASEO_HOME)!==normalized(HOME)||daemonUrl()!==URL)throw Error('patchDaemonConfig 前目标核对失败');
    await raw.patchDaemonConfig({providers:patch});
    const {config:after}=await raw.getDaemonConfig();
    const actual=Object.fromEntries(Object.keys(patch).map(id=>[id,{enabled:after.providers?.[id]?.enabled}]));
    if(JSON.stringify(actual)!==JSON.stringify(patch))throw Error('启用状态读回不一致：'+JSON.stringify(actual));
    snapshot.status=restore?'restored':'isolated';snapshot[restore?'restoredAt':'isolatedAt']=new Date().toISOString();snapshot[restore?'restoredReadback':'isolatedReadback']=actual;
    fs.writeFileSync(file,JSON.stringify(snapshot,null,2)+'\n','utf8');console.log(snapshot.status+'；启用状态读回一致：'+file);
  }finally{await raw.close();}
  process.exit(0);
}

const start=Date.now(),deadline=start+570000,runId=new Date(start).toISOString().replace(/[-:.TZ]/g,'')+'-'+randomUUID().slice(0,6);
fs.mkdirSync(OUT,{recursive:true});
const result={runId,url:URL,home:HOME,startedAt:new Date(start).toISOString(),scenarios:[],protocolNotes:['review 不能作用于已 done 的线；S1 在第二阶段先建 L2，再对 L2 开独立终验。','假回合在继承宿主 PASEO_AGENT_ID/PASEO_AGENT_CWD 的独立无模型进程执行，供插件核对归属与归档。'],processAudit:{samples:0,violations:[]}};
const write=(name,value)=>fs.writeFileSync(path.join(OUT,name),JSON.stringify(value,null,2)+'\n','utf8');
const save=()=>write('e2e-result.json',result);
const id=()=> 'fake-'+randomUUID();
function check(step,condition,expected,actual){if(!condition)throw Error(`${step}：期望 ${JSON.stringify(expected)}；实际 ${JSON.stringify(actual)}`);}
async function bounded(promise,label,ms=30000){
  let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' 超时')),Math.min(ms,Math.max(1,deadline-Date.now())));})]);}finally{clearTimeout(timer);}
}
async function until(step,read,predicate,expected,ms=65000){
  const end=Math.min(Date.now()+ms,deadline);let actual;
  while(Date.now()<end){assertAudit();actual=await bounded(read(),step);if(predicate(actual))return actual;await sleep(250);}
  check(step,false,expected,actual);
}
function git(cwd,args){
  const r=spawnSync('git',['-c','core.autocrlf=false','-C',cwd,...args],{encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
  check('git '+args.join(' '),r.status===0,'退出码 0',{status:r.status,stderr:r.stderr,error:r.error?.message});return r.stdout.trim();
}
function fixture(dir){
  check('新建隔离目录',!fs.existsSync(dir),'不存在',dir);fs.mkdirSync(dir,{recursive:true});
  git(dir,['init','--quiet']);fs.writeFileSync(path.join(dir,'fixture.txt'),'roomfake e2e fixture\n');git(dir,['add','fixture.txt']);
  git(dir,['-c','user.name=Room Fake','-c','user.email=roomfake@invalid.local','commit','--quiet','-m','roomfake fixture']);
  fs.appendFileSync(path.join(dir,'.git','info','exclude'),'\n/DELIVERY.md\n/REVIEW.md\n');return dir;
}

// Sample only descendants of the verified 7019 daemon; daily processes are never touched.
const monitorSource=String.raw`
$ErrorActionPreference='Stop'
while($true){
  $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 7019 -ErrorAction SilentlyContinue)
  if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1'){throw '7019 listener identity invalid'}
  $all=@(Get-CimInstance Win32_Process)
  $daemon=$all | Where-Object ProcessId -eq $listeners[0].OwningProcess
  if(-not $daemon -or $daemon.CommandLine -notlike '*room-0.13-test*'){throw '7019 daemon identity invalid'}
  $ids=[Collections.Generic.HashSet[int]]::new();[void]$ids.Add([int]$daemon.ProcessId)
  do{$changed=$false;foreach($item in $all){if($ids.Contains([int]$item.ParentProcessId) -and $ids.Add([int]$item.ProcessId)){$changed=$true}}}while($changed)
  $rows=@($all | Where-Object {$ids.Contains([int]$_.ProcessId)} | ForEach-Object {
    $model=($_.Name -match '^(claude|codex|devin)(\.exe|\.cmd)?$') -or ($_.CommandLine -match '(?i)([\\/](claude-code|codex|devin)([\\/ .]|$)|@anthropic-ai[\\/]claude-code|@openai[\\/]codex)')
    $row=@{pid=$_.ProcessId;parent=$_.ParentProcessId;name=$_.Name;model=[bool]$model}
    if($model){$row.command=([string]$_.CommandLine) -replace '(?i)(--(?:api-key|token|password)(?:=|\s+))\S+','$1[REDACTED]'}
    $row
  })
  @{at=[DateTime]::UtcNow.ToString('o');daemonPid=$daemon.ProcessId;processes=$rows} | ConvertTo-Json -Compress -Depth 5
  Start-Sleep -Milliseconds 750
}
`;
const auditFile=path.join(OUT,'process-audit-'+runId+'.ndjson');
const monitor=spawn('powershell',['-NoProfile','-NonInteractive','-Command',monitorSource],{windowsHide:true,stdio:['ignore','pipe','pipe']});
let monitorBuffer='',monitorError='',stoppingMonitor=false;
monitor.stdout.setEncoding('utf8');
monitor.stdout.on('data',chunk=>{
  monitorBuffer+=chunk;let pos;
  while((pos=monitorBuffer.indexOf('\n'))>=0){
    const line=monitorBuffer.slice(0,pos).trim();monitorBuffer=monitorBuffer.slice(pos+1);if(!line)continue;
    try{const sample=JSON.parse(line);fs.appendFileSync(auditFile,line+'\n');result.processAudit.samples++;for(const p of sample.processes)if(p.model)result.processAudit.violations.push({...p,at:sample.at});}
    catch(error){monitorError='进程采样解析失败：'+error.message;}
  }
});
monitor.stderr.setEncoding('utf8');monitor.stderr.on('data',chunk=>{monitorError+=chunk;});
monitor.on('error',error=>{monitorError+=error.message;});
monitor.on('exit',(code,signal)=>{if(!stoppingMonitor)monitorError+=`采样器提前退出 ${code}/${signal}`;});
let c,originalPrefs,prefsChanged=false,baselineAgents,offStream;
const controllerIds=new Set(),controllerEvents=new Map(),observedTurns=new Set();
function assertAudit(){check('禁止真智能体进程',!monitorError&&!result.processAudit.violations.length,'无采样错误且零 Claude/Codex/Devin 进程',{error:monitorError,violations:result.processAudit.violations});}
async function listAgents(){
  const agents=[],seen=new Set();let cursor;
  for(;;){
    const page=await bounded(c.fetchAgents({filter:{includeArchived:true},page:{limit:200,...(cursor?{cursor}:{})}}),'会话快照');
    agents.push(...page.entries.map(e=>e.agent));if(!page.pageInfo.hasMore)return agents;
    const next=page.pageInfo.nextCursor;check('会话分页游标',!!next&&!seen.has(next),'新的 nextCursor',page.pageInfo);seen.add(next);cursor=next;
  }
}
async function call(method,input){assertAudit();return bounded(rpc(c,method,input),method,method==='room.controller.create'?90000:30000);}
async function view(scene){const reply=await call('room.get',{roomId:scene.roomId});check('room.get',!!reply.view,'有效视图',reply);return reply.view;}
const ledger=scene=>fs.readFileSync(path.join(scene.recordDir,'room.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
async function command(scene,command,options={},line=null){
  const input={requestId:id(),roomId:scene.roomId,command,line,options,callerId:null};let reply;
  try{reply=await call('room.line',input);}
  catch(error){
    if(!/timed?\s*out|超时/i.test(error.message))throw error;
    scene.steps.push({step:command+' 等原编号回执',requestId:input.requestId,error:error.message});save();
    reply=await until(command+' 原编号回执',()=>call('room.line',{...input,queryId:input.requestId}),r=>!['unconfirmed','not_found'].includes(r.status),'command_completed',90000);
  }
  scene.steps.push({step:command+(line?' '+line:''),options,reply});save();check(command,reply.ok,true,reply);return reply;
}
async function host(scene,action,payload){
  const v=await view(scene),reply=await call('room.controller.act',{requestId:id(),roomId:scene.roomId,action,baseSeq:v.baseSeq,payload});
  scene.steps.push({step:'主持人 '+action,payload,reply});save();check('主持人 '+action,reply.ok,true,reply);return reply;
}
function eventsContain(scene,types){
  const actual=ledger(scene).map(e=>e.event);check('账本事件',types.every(type=>actual.includes(type)),types,actual);scene.eventTypes=[...new Set(actual)];
}
async function status(scene,line,expected){
  const reply=await command(scene,'status',{},line),actual=reply.lines?.find(l=>l.line===line)?.status;
  check('status '+line,expected.includes(actual),expected,actual);return reply;
}
async function dispatch(scene,commands,title='实施',dir=scene.workdir){
  const brief=path.join(scene.base,'brief-'+randomUUID()+'.md');fs.writeFileSync(brief,'# 无模型测试\n'+commands+'\n');
  const task=(await view(scene)).tasks.find(t=>t.id==='T1').current;
  const reply=await command(scene,'dispatch',{title,tier:'照做',brief,workdir:dir,task});check('线号',!!reply.line,'L<n>',reply);
  return reply.line;
}
async function checked(scene,line,passed=true,round=1){
  const v=await until('等待机械核对 '+line,()=>view(scene),v=>!!v.lines.find(l=>l.id===line)?.rounds.find(r=>r.n===round)?.checks?.length,'checks 非空');
  const r=v.lines.find(l=>l.id===line).rounds.find(r=>r.n===round);
  check('核对 '+line,passed?r.checks.every(c=>c.status==='passed'):r.checks.some(c=>c.status==='failed'),passed?'全部通过':'有 failed 项',r.checks);
  const event=ledger(scene).find(e=>e.event==='round_checked'&&e.line_id===line&&e.round===round);
  check('账本与视图核对一致',JSON.stringify(event?.checks)===JSON.stringify(r.checks),r.checks,event);
  scene.steps.push({step:'核对 '+line+' r'+round,checks:r.checks,verdict:r.verdict});return r;
}
async function delivered(scene,line,round=1){
  const notices=await until('等待结果入队 '+line,async()=>ledger(scene),events=>events.some(e=>e.event==='notice_queued'&&e.kind==='result'&&e.line_id===line&&e.round===round),'result notice');
  const notice=notices.findLast(e=>e.event==='notice_queued'&&e.kind==='result'&&e.line_id===line&&e.round===round);
  await until('自动结果通知送达 '+line,()=>view(scene),()=>ledger(scene).some(e=>e.event==='notice_delivered'&&(e.notice_id===notice.notice_id||e.member_ids?.includes(notice.notice_id))),'notice_delivered',75000);
  const v=await view(scene);check('送达后视图',v.lines.find(l=>l.id===line).current.phase==='delivered','delivered',v.lines.find(l=>l.id===line).current.phase);
  await status(scene,line,['delivered']);
  const timeline=await until('总控实时事件收到结果',async()=>controllerEvents.get(v.controller.agentId)??[],items=>items.some(item=>item.type==='user_message'&&item.text.includes(notice.text)),notice.text,10000);
  write(runId+'-'+scene.name+'-controller-timeline.json',timeline);scene.steps.push({step:'结果送达 '+line+' r'+round,notice});return notice;
}
async function archived(scene,line){
  const v=await until('会话及工作区归档 '+line,()=>view(scene),v=>{
    const intents=(v.archives??[]).filter(a=>a.lineId===line);return intents.some(a=>a.kind==='agent')&&intents.some(a=>a.kind==='workspace')&&intents.every(a=>a.status==='success');
  },'agent/workspace archive success');
  const intents=v.archives.filter(a=>a.lineId===line);
  for(const a of intents.filter(a=>a.kind==='agent')){
    const fetched=await bounded(c.fetchAgent(a.target),'归档会话');check('宿主归档会话',!!fetched?.agent?.archivedAt,'archivedAt',fetched?.agent);
  }
  for(const a of intents.filter(a=>a.kind==='workspace')){
    check('工作区归档账本',ledger(scene).some(e=>e.event==='line_archived'&&e.workspace_ids?.includes(a.target)),a.target,ledger(scene).filter(e=>e.event==='line_archived'));
    const workspaces=await bounded(c.fetchWorkspaces({filter:{idPrefix:a.target}}),'宿主工作区归档');
    check('宿主活跃工作区已移除',!workspaces.entries.some(w=>w.id===a.target),'不在宿主活跃工作区列表',workspaces.entries);
  }
  scene.steps.push({step:'归档 '+line,intents});
}
async function create(scene){
  scene.base=path.join(ROOT,scene.name,runId);scene.projectDir=fixture(path.join(scene.base,'project'));scene.workdir=fixture(path.join(scene.base,'line'));
  const {newControllerRules}=await import('../shared/core/controller.ts');
  const rules=newControllerRules();
  for(const tier of rules.tiers)Object.assign(tier,{provider:'roomfake',model:'roomfake-model',thinking:null,mode:'bypass',fast:false,terminal:true,approval:false,name:'假智能体 · '+(tier.alias??tier.name),nameIsGenerated:false});
  rules.temporary=[];
  const input={requestId:id(),spec:{shortName:'room-test-fake-'+scene.name,projectDir:scene.projectDir,recordDir:path.join(scene.base,'records'),rules,controller:{source:'new',provider:'roomfake',model:'roomfake-model',thinking:null,mode:'bypass'}}};
  scene.creationRequestId=input.requestId;save();let reply;
  const recover=async error=>{
    scene.steps.push({step:'建房等原编号回执',requestId:input.requestId,error});save();
    const {requestFingerprint}=await import('../shared/core/client-cache.ts');
    const fingerprint=requestFingerprint('create',input.spec,0);
    const receipt=await until('建房原编号回执',()=>call('room.controller.create-result',{requestId:input.requestId,fingerprint}),r=>r.status==='completed','completed create receipt',90000);
    return receipt.reply;
  };
  try{reply=await call('room.controller.create',input);}
  catch(error){if(!/timed?\s*out|超时/i.test(error.message))throw error;reply=await recover(error.message);}
  if(!reply.ok&&reply.code==='unconfirmed')reply=await recover(reply.error);
  check('建房',reply.ok,true,reply);scene.roomId=reply.roomId;scene.recordDir=reply.recordDir;
  await until('总控就绪',()=>view(scene),v=>!!v.controller.agentId,'总控 agentId');
  const controller=(await view(scene)).controller.agentId;controllerIds.add(controller);controllerEvents.set(controller,[]);
  await bounded(c.setAgentTimelineSubscription([...controllerIds]),'订阅本轮总控实时事件');
  await command(scene,'task',{'task-action':'new',title:scene.name+' 无模型任务',steps:JSON.stringify(scene.name==='S1'?['实施','终验']:['实施'])});
  const proposed=(await view(scene)).tasks.find(t=>t.id==='T1');check('任务待确认',proposed?.status==='proposed','proposed',proposed);
  await host(scene,'task',{op:'confirm',task:'T1',revision:proposed.revision});
  const task=(await view(scene)).tasks.find(t=>t.id==='T1');check('主持人确认',task.status==='active'&&task.current==='T1.1','active / T1.1',task);
  eventsContain(scene,['tasks_enabled','task_proposed','task_confirmed']);
}
async function runScene(name,fn){
  const scene={name,status:'RUNNING',steps:[]},at=Date.now();result.scenarios.push(scene);save();
  try{await create(scene);await fn(scene);scene.finalView=await view(scene);eventsContain(scene,['line_created','round_planned','round_sent']);scene.status='PASS';}
  catch(error){scene.status='FAIL';scene.error=error.stack??String(error);console.error(name+' FAIL '+error.message);if(scene.roomId){try{scene.finalView=await view(scene);}catch(e){scene.captureError=e.message;}}}
  finally{
    scene.elapsedMs=Date.now()-at;
    if(scene.recordDir&&fs.existsSync(path.join(scene.recordDir,'room.jsonl')))fs.copyFileSync(path.join(scene.recordDir,'room.jsonl'),path.join(OUT,runId+'-'+name+'-room.jsonl'));
    write(runId+'-'+name+'.json',scene);save();console.log(name+' '+scene.status+' '+scene.elapsedMs+'ms');
  }
}
try{
  c=await bounded(connect('roomfake-e2e-'+runId),'连接 7019');
  offStream=c.subscribe(event=>{
    if(event.type!=='agent_stream'||!controllerIds.has(event.agentId))return;
    if(['turn_started','turn_completed','turn_failed','turn_canceled'].includes(event.event.type))observedTurns.add(event.agentId);
    if(event.event.type==='timeline'&&observedTurns.has(event.agentId))controllerEvents.get(event.agentId)?.push(event.event.item);
  });
  const {config:daemonConfig}=await bounded(c.getDaemonConfig(),'测试宿主配置');
  const enabled=Object.entries(daemonConfig.providers??{}).filter(([provider,config])=>provider!=='roomfake'&&config.enabled!==false).map(([provider])=>provider);
  for(const provider of ['claude','codex','devin'])if(daemonConfig.providers?.[provider]?.enabled!==false&&!enabled.includes(provider))enabled.push(provider);
  check('真实 provider 必须预先禁用',enabled.length===0,'所有真实 provider enabled=false；防止宿主后台目录/元数据生成启动真实 CLI',enabled);
  check('后台元数据配置仅允许 roomfake',!(daemonConfig.metadataGeneration?.providers??[]).some(p=>p.provider!=='roomfake'),'空列表或仅 roomfake',daemonConfig.metadataGeneration);
  result.providerIsolation={allRealProvidersDisabled:true,metadataGeneration:daemonConfig.metadataGeneration};
  baselineAgents=new Set((await listAgents()).map(a=>a.id));
  const providers=await bounded(c.listAvailableProviders(),'提供方列表');check('roomfake 已注册',providers.providers.some(p=>p.provider==='roomfake'&&p.available),'可用 roomfake',providers);
  const settings=await bounded(c.invokePluginRpc('discussion-room','settings.controllers.read',{}),'厂家设置');check('读厂家设置',settings.status==='ready','ready',settings);
  const values={...settings.values,providers:{...settings.values.providers,roomfake:{controller:true,task:true,controllerReason:'',taskReason:''}}};
  const saved=await bounded(c.invokePluginRpc('discussion-room','settings.controllers.write',{revision:settings.revision,values}),'写厂家设置');check('保存测试厂家设置',saved.status==='saved','saved',saved);result.providerSetting={before:settings.values.providers.roomfake??null,after:saved.values.providers.roomfake};
  originalPrefs=await call('room.session.preferences',{action:'read'});check('读取归档设置',originalPrefs.ok,true,originalPrefs);
  result.archiveSettings={before:originalPrefs.values.archive,temporarilyEnabled:false};
  if(!Object.values(originalPrefs.values.archive).every(Boolean)){
    const prefs=await call('room.session.preferences',{action:'write',prefsVersion:originalPrefs.prefsVersion,values:{...originalPrefs.values,archive:{review:true,implementation:true,replaced:true,controller:true}}});check('启用测试归档设置',prefs.ok,true,prefs);prefsChanged=true;result.archiveSettings.temporarilyEnabled=true;
  }
  await until('进程采样就绪',async()=>({samples:result.processAudit.samples,error:monitorError}),x=>x.samples>0||!!x.error,'至少一次成功采样',15000);check('进程采样启动',!monitorError,'无错误',monitorError);
  await runScene('S1',async s=>{
    const line=await dispatch(s,'FAKE: deliver 0');check('首条线',line==='L1','L1',line);await checked(s,line);await delivered(s,line);const todoReply=await command(s,'status',{},line);check('真实宿主保留 todo',typeof todoReply.todo==='string'&&todoReply.todo.includes(line+' 已交付'),'room.line 回复含 todo',todoReply);s.todoVerified=true;await command(s,'done',{},line);await status(s,line,['done']);await archived(s,line);
    await command(s,'task',{'task-action':'goto',task:'T1.2'});check('进入第二阶段',(await view(s)).tasks[0].current==='T1.2','T1.2',(await view(s)).tasks[0]);
    // room.line review requires an unfinished existing line, so create L2 before its independent review.
    const reviewLine=await dispatch(s,'FAKE: deliver 0','终验准备',fixture(path.join(s.base,'review-line')));await checked(s,reviewLine);await delivered(s,reviewLine);
    const brief=path.join(s.base,'review.md');fs.writeFileSync(brief,'FAKE: review 通过\n');
    await command(s,'review',{brief,tier:'终验',task:'T1.2'},reviewLine);const round=await checked(s,reviewLine,true,2);check('终验结论',round.verdict==='通过','通过',round.verdict);
    await delivered(s,reviewLine,2);await command(s,'done',{},reviewLine);await archived(s,reviewLine);
    await command(s,'task',{'task-action':'done',task:'T1'});check('任务完成',(await view(s)).tasks[0].status==='done','done',(await view(s)).tasks[0]);
    eventsContain(s,['round_checked','notice_delivered','line_finish_requested','task_stage_entered','task_done','session_archive_finished','line_archived']);
  });
  await runScene('S2',async s=>{
    const line=await dispatch(s,'FAKE: deliver 1');await checked(s,line,false);const notice=await delivered(s,line);
    check('失败通知',notice.text.includes('不通过'),'不通过',notice.text);
    const next='有未通过或未核对的项：返工，或在回复主持人时说明为什么仍可接受。';check('0.15.4 下一步',notice.text.split('\n').includes(next),next,notice.text);
    check('失败为退出码项',ledger(s).some(e=>e.event==='round_checked'&&e.checks.some(c=>c.name==='末行格式'&&c.status==='failed'&&c.detail==='自检退出码：1')),'退出码 1 失败',ledger(s).filter(e=>e.event==='round_checked'));
    await command(s,'done',{note:'测试保留不通过事实'},line);await archived(s,line);await command(s,'task',{'task-action':'done',task:'T1'});
    eventsContain(s,['round_checked','notice_delivered','line_finish_requested']);
  });
  await runScene('S3',async s=>{
    const line=await dispatch(s,'FAKE: permission\nFAKE: deliver 0');
    const v=await until('待批准视图',()=>view(s),v=>v.lines.find(l=>l.id===line)?.current.phase==='permission','permission');await status(s,line,['permission']);
    const agentId=v.lines.find(l=>l.id===line).current.agentId,agent=(await bounded(c.fetchAgent(agentId),'批准前会话')).agent;
    check('原生权限请求',agent.pendingPermissions.length===1,'1 个权限请求',agent.pendingPermissions);check('批准前不得交付',!fs.existsSync(path.join(s.workdir,'DELIVERY.md')),false,true);
    eventsContain(s,['round_progress']);check('账本待批准',ledger(s).some(e=>e.event==='round_progress'&&e.phase==='permission'),'round_progress permission',ledger(s).filter(e=>e.event==='round_progress'));
    await bounded(c.respondToPermission(agentId,agent.pendingPermissions[0].id,{behavior:'allow'}),'主持人批准');s.steps.push({step:'主持人原生批准',agentId,permissionId:agent.pendingPermissions[0].id});
    await checked(s,line);await delivered(s,line);const todoReply=await command(s,'status',{},line);check('真实宿主保留 todo',typeof todoReply.todo==='string'&&todoReply.todo.includes(line+' 已交付'),'room.line 回复含 todo',todoReply);s.todoVerified=true;await command(s,'done',{},line);await archived(s,line);await command(s,'task',{'task-action':'done',task:'T1'});
    eventsContain(s,['round_checked','notice_delivered','line_finish_requested']);
  });
  await runScene('S4',async s=>{
    const line=await dispatch(s,'FAKE: crash');await until('中途出错视图',()=>view(s),v=>['error','interrupted'].includes(v.lines.find(l=>l.id===line)?.current.phase),'error / interrupted');await status(s,line,['error','interrupted']);
    check('账本出错',ledger(s).some(e=>e.event==='round_interrupted'||e.event==='round_progress'&&e.phase==='error'),'round_progress error / round_interrupted',ledger(s).map(e=>e.event));
    await command(s,'abandon',{note:'预期 crash，结束测试轮'},line);await command(s,'done',{},line);await status(s,line,['done']);await archived(s,line);await command(s,'task',{'task-action':'done',task:'T1'});
    eventsContain(s,['process_ownership','round_aborted','line_finish_requested']);
  });
  for(const scene of result.scenarios.filter(s=>s.roomId)){
    const agents=[scene.finalView?.controller?.agentId,...(scene.finalView?.lines??[]).flatMap(l=>l.rounds.map(r=>r.agentId))].filter(Boolean);
    for(const agentId of new Set(agents)){const agent=(await bounded(c.fetchAgent(agentId),'无模型会话核查'))?.agent;check('所有测试会话使用 roomfake',agent?.provider==='roomfake','roomfake',{agentId,provider:agent?.provider});}
    if(scene.status==='PASS')await host(scene,'finish',{archive:true});
  }
  result.newAgents=(await listAgents()).filter(a=>!baselineAgents.has(a.id)).map(a=>({id:a.id,provider:a.provider,status:a.status,archivedAt:a.archivedAt??null}));
  check('宿主新增会话全部为 roomfake',result.newAgents.length>0&&result.newAgents.every(a=>a.provider==='roomfake'),'只新增 roomfake 会话',result.newAgents);
  check('无真模型进程',result.processAudit.samples>0&&!result.processAudit.violations.length&&!monitorError,'有效采样、零模型进程、无采样错误',{...result.processAudit,error:monitorError});
  check('总耗时',Date.now()-start<600000,'< 10 分钟',Date.now()-start);
}catch(error){result.error=error.stack??String(error);console.error(error.stack??error);}
finally{
  if(c&&prefsChanged){try{const current=await bounded(rpc(c,'room.session.preferences',{action:'read'}),'读待恢复设置');const restored=await bounded(rpc(c,'room.session.preferences',{action:'write',prefsVersion:current.prefsVersion,values:originalPrefs.values}),'恢复设置');check('恢复测试归档设置',restored.ok,true,restored);result.archiveSettings.restored=true;}catch(error){result.cleanupError=error.message;}}
  offStream?.();if(c){try{await bounded(c.setAgentTimelineSubscription([]),'关闭实时订阅',10000);}catch(error){result.cleanupError=[result.cleanupError,error.message].filter(Boolean).join('；');}try{await c.close();}catch(error){result.cleanupError=[result.cleanupError,error.message].filter(Boolean).join('；');}}stoppingMonitor=true;monitor.kill();
  result.processAudit.file=auditFile;result.processAudit.error=monitorError||null;
  result.elapsedMs=Date.now()-start;result.finishedAt=new Date().toISOString();
  result.passed=!result.error&&!result.cleanupError&&result.scenarios.length===4&&result.scenarios.every(s=>s.status==='PASS');save();
  console.log(JSON.stringify({passed:result.passed,elapsedMs:result.elapsedMs,scenarios:result.scenarios.map(s=>({name:s.name,status:s.status,elapsedMs:s.elapsedMs})),processAudit:result.processAudit},null,2));
  if(!result.passed)process.exitCode=1;
}
