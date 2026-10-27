import type {ControllerAdapter,AgentBrief} from './adapter/paseo.ts';
import type {Room,RoomStore} from './store.ts';
import type {ArchiveIntent,ControllerLine,ControllerRound} from '../shared/core/controller.ts';
import {SendQueue} from './send-queue.ts';
import type {ProjectCleanup} from './project-cleanup.ts';
import {readSessionPreferencesForRuntime} from './session-preferences.ts';
import {realpathOrVanished} from './realpath.ts';
import {workspaceHasChanges} from './git-facts.ts';

// 0.14.3 (R02): same rule as canonicalDirectory — only a vanished directory (ENOENT/ENOTDIR)
// compares by its resolved path; other realpath failures propagate instead of silently comparing
// an unverifiable workspace location.
const canonical=(dir:string)=>realpathOrVanished(dir).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const inside=(parent:string,child:string)=>{const p=canonical(parent),c=canonical(child);return c===p||c.startsWith(p+'/');};

/** Archive calls never imply task completion. The ledger owns intent and outcome. */
export class SessionArchiver {
 static readonly RETRY_BASE_MS=5*60_000;
 static readonly RETRY_MAX_MS=60*60_000;
 private adapter:ControllerAdapter;private store:RoomStore;private resources:SendQueue;private projects:ProjectCleanup|null;private clock:()=>number;
 private gitChecks=new Map<string,{cwd:string;next:number;reason:string|null}>();
 /** O07: in-memory backoff for deferred intents; seq is the room's lastSeq when the defer was recorded. */
 private retries=new Map<string,{attempt:number;next:number;seq:number}>();
 constructor(adapter:ControllerAdapter,store:RoomStore,resources:SendQueue,projects:ProjectCleanup|null=null,clock:()=>number=Date.now){this.adapter=adapter;this.store=store;this.resources=resources;this.projects=projects;this.clock=clock;}
 private due(room:Room,a:ArchiveIntent){const r=this.retries.get(a.id);return !r||r.next<=this.clock()||room.state.lastSeq>r.seq;}
 private deferred(room:Room,a:ArchiveIntent){const previous=this.retries.get(a.id)?.attempt??0,attempt=previous+1;this.retries.set(a.id,{attempt,next:this.clock()+Math.min(SessionArchiver.RETRY_BASE_MS*2**(attempt-1),SessionArchiver.RETRY_MAX_MS),seq:room.state.lastSeq});}
 private validReview(r:ControllerRound){return r.role==='review'&&['通过','不通过'].includes(r.verdict??'')&&!!r.checks?.some(c=>c.name==='结果文件新鲜'&&c.status==='passed')&&!!r.checks?.some(c=>c.name==='末行格式'&&c.status==='passed');}
 intend(room:Room,principle:ArchiveIntent['principle'],line:ControllerLine|null,r:ControllerRound|null,target:string,trigger:string|null=null,kind:'agent'|'workspace'='agent'){
  const id=`${kind}:${target}`;if(room.state.controller!.archives?.some(a=>a.id===id))return;
  room.append({event:'session_archive_intended',archive_id:id,principle,target,kind,line_id:line?.id??null,round:r?.n??null,trigger_notice:trigger});
 }
 /** R753: only the result notice queued for the latest round_checked counts; an older delivered notice of the same round does not. */
 private latestResultNotice(room:Room,line:ControllerLine,r:ControllerRound){
  let check:{seq:number}|undefined;for(let i=room.events.length-1;i>=0;i--){const e=room.events[i];if(e.event==='round_checked'&&e.line_id===line.id&&e.round===r.n){check=e;break;}}
  if(!check)return null;const legacyId=`${line.id}-r${r.n}-result`,id=`${legacyId}-s${check.seq}`,c=room.state.controller!;
  const legacy=room.events.find(e=>e.event==='notice_queued'&&e.notice_id===legacyId);
  return c.notices.find(n=>n.id===id)??(legacy&&legacy.seq>check.seq?c.notices.find(n=>n.id===legacyId)??null:null);
 }
 collect(room:Room){
  const read=readSessionPreferencesForRuntime();if(read.error)return;this.collectWith(room,read.values.archive);
 }
 private collectWith(room:Room,prefs:{review:boolean}){
  const c=room.state.controller!;
  if(prefs.review)for(const line of c.lines)for(const r of line.rounds){if(!r.agentId||!this.validReview(r))continue;const n=this.latestResultNotice(room,line,r);if(n?.status==='delivered')this.intend(room,'review',line,r,r.agentId,n.id);}
 }
 implementation(room:Room,line:ControllerLine,enabled:boolean){if(!enabled)return;const read=readSessionPreferencesForRuntime();if(read.error||!read.values.archive.implementation)return;for(const r of line.rounds)if(r.role==='implementation'&&r.agentId)this.intend(room,'implementation',line,r,r.agentId);}
 replaced(room:Room,line:ControllerLine,r:ControllerRound){const read=readSessionPreferencesForRuntime();if(read.error||!read.values.archive.replaced)return;for(const old of line.rounds.filter(p=>p.n<r.n&&p.agentId&&p.agentId!==r.agentId))this.intend(room,'replaced',line,old,old.agentId!);}
 controller(room:Room,enabled:boolean){const c=room.state.controller!,read=readSessionPreferencesForRuntime();if(enabled&&!read.error&&read.values.archive.controller&&c.agentId&&c.plan?.source==='new'&&c.plan.agentId===c.agentId)this.intend(room,'controller',null,null,c.agentId);}
 private guard(room:Room,a:ArchiveIntent,meta:AgentBrief):string|null{
  const c=room.state.controller!,line=c.lines.find(l=>l.id===a.lineId),r=line?.rounds.find(r=>r.n===a.round);
  const created=line?.rounds.find(p=>p.newSession&&p.agentId===a.target);
  const owned=a.principle==='controller'?c.plan?.source==='new'&&c.plan.agentId===a.target:!!created;
  if(!owned||meta.labels?.['discussion-room.room']!==room.id)return '不是任务台自己创建的会话';
  if(created&&(meta.labels?.['discussion-room.round']!==String(created.n)||meta.labels?.['discussion-room.role']!==created.role))return '实际创建轮次或角色标签不一致';
  if(a.principle==='controller'&&meta.labels?.['discussion-room.role']!=='controller'||a.principle!=='controller'&&meta.labels?.['discussion-room.line']!==line?.id)return '创建身份标签不一致';
  if(a.principle==='review'&&line&&r&&this.latestResultNotice(room,line,r)?.status!=='delivered')return '最新一次核对的结果通知尚未送达，延后归档';
  if((meta.rawStatus??meta.status)==='running'||meta.activeTurnId||meta.pendingWork||meta.pendingPermissions.length)return '会话正在运行或等批准，延后归档';
  for(const other of this.store.rooms.values()){
   const oc=other.state.controller;if(!oc)continue;
   if(!other.state.closed&&oc.agentId===a.target&&!(other===room&&a.principle==='controller'&&c.closeIntent))return '总控仍在使用此会话';
   for(const l of oc.lines)for(const p of l.rounds){
    if(p.agentId!==a.target)continue;
    if(p.processes.length||p.processError)return '有残留进程或进程核对出错';
    if(p.role==='review'&&!this.validReview(p))return '终验没有新鲜有效结论，保留';
    if(!p.sent&&!p.aborted)return '存在待恢复的创建或派活意图';
    if(!other.state.closed&&!l.done&&l.rounds.at(-1)===p&&p!==r)return '新一轮或其他有效引用仍在使用';
    if(!l.done&&l.rounds.at(-1)===p&&a.principle!=='review'&&a.principle!=='controller')return '当前任务线尚未完成，保留';
   }
  }
  return null;
 }
 private finish(room:Room,a:ArchiveIntent,status:'success'|'failed'|'unknown'|'deferred',reason:string){
  if(a.status!==status||a.reason!==reason){
   room.append({event:'session_archive_finished',archive_id:a.id,status,reason});
   if(status==='success'){const line=room.state.controller!.lines.find(l=>l.id===a.lineId);if(line){const agents=a.kind==='agent'?[a.target]:[],workspaces=a.kind==='workspace'?[a.target]:[];if(agents.some(id=>!line.archivedAgents.includes(id))||workspaces.some(id=>!line.archivedWorkspaces.includes(id)))room.append({event:'line_archived',line_id:line.id,agent_ids:agents,workspace_ids:workspaces});}else if(a.kind==='agent'&&!room.state.controller!.archived)room.append({event:'controller_archived',agent_id:a.target});}
  }
  // O07: a deferred intent is not asked again until its backoff expires, unless the room's ledger
  // gains an event (recorded seq) — that early retry is what keeps "archive after the notice arrives"
  // from waiting an hour. Other results clear the backoff.
  if(status==='deferred')this.deferred(room,a);else {this.retries.delete(a.id);this.gitChecks.delete(a.target);}
 }
 /** R753: a workspace archive closes every session inside it, so unknown membership waits for the host instead of archiving automatically. */
 private async workspace(room:Room,a:ArchiveIntent):Promise<{status:'deferred'|'unknown';reason:string}|null>{
  const c=room.state.controller!,line=c.lines.find(l=>l.id===a.lineId),r=line?.rounds.find(r=>r.n===a.round);
  if(!r?.ownedWorkspace||r.workspaceId!==a.target||a.target===c.workspaceId||a.target===c.plan?.workspaceId)return {status:'deferred',reason:'主工作区或不是自建工作区，保留'};
  let agents:Map<string,AgentBrief>,workspaces:{id:string;cwd:string}[];
  try{agents=await this.adapter.listAgents({fresh:true});workspaces=await this.adapter.listWorkspaces();}catch(error){return {status:'deferred',reason:'工作区元数据读取失败：'+String(error)};}
  const unknown=(why:string)=>({status:'unknown' as const,reason:why+'，不能自动归档工作区；请在原生页核对，元数据补齐后可点重试归档，否则请在原生页自行处理'});
  const ws=workspaces.find(w=>w.id===a.target);if(!ws?.cwd)return unknown('宿主没有列出该工作区或它的目录');
  const own=r.agentId?agents.get(r.agentId):undefined;if(!own)return unknown('本轮会话不在宿主会话列表里');if(!own.workspaceId)return unknown('本轮会话的所属工作区未知');
  for(const agent of agents.values())if(agent.workspaceId===a.target&&!agent.archivedAt)return {status:'deferred',reason:'工作区仍有要保留的会话'};
  // 0.14.3 r1 (RV03): an unverifiable directory comparison is this intent's deferred result, not
  // a thrown failure that would abort the whole archive pass.
  try{for(const agent of agents.values())if(!agent.workspaceId&&!agent.archivedAt&&(!agent.cwd||inside(ws.cwd,agent.cwd)))return unknown('有会话的所属工作区未知且可能在该工作区内');}
  catch(error){return {status:'deferred',reason:'工作区目录核对失败：'+String(error)};}
  for(const other of this.store.rooms.values())for(const l of other.state.controller?.lines??[])for(const p of l.rounds)if(p.workspaceId===a.target&&!p.sent&&!p.aborted)return {status:'deferred',reason:'工作区仍有待恢复的创建意图'};
  let ownedWorktree:boolean;
  try{
   const activity=await this.adapter.workspaceActivity(a.target);
   if(typeof activity.paseoOwnedWorktree!=='boolean')throw Error('工作区归属描述不可用');
   ownedWorktree=activity.paseoOwnedWorktree;
   if(activity.terminals.length)return {status:'deferred',reason:'工作区还有终端开着，先不归档'};
   if(activity.scripts.some(s=>s.running))return {status:'deferred',reason:'工作区还有脚本在跑，先不归档'};
  }catch(error){return {status:'deferred',reason:'工作区终端或脚本读取失败：'+(error instanceof Error?error.message:String(error))};}
  if(ownedWorktree){
   // 0.16.0 fix: cache only a blocking Git result so new ledger events cannot spawn repeated checks.
   let checked=this.gitChecks.get(a.target);
   if(!checked||checked.cwd!==ws.cwd||checked.next<=this.clock()){
    let reason:string|null=null;
    try{if(await workspaceHasChanges(ws.cwd))reason='工作区里还有未提交的改动，先不归档';}
    catch(error){reason='工作区 Git 读取失败：'+(error instanceof Error?error.message:String(error));}
    checked={cwd:ws.cwd,next:this.clock()+SessionArchiver.RETRY_BASE_MS,reason};
    if(reason)this.gitChecks.set(a.target,checked);else this.gitChecks.delete(a.target);
   }
   if(checked.reason)return {status:'deferred',reason:checked.reason};
  }else this.gitChecks.delete(a.target);
  return null;
 }
 /** True when the latest step of this intent is a host call, so an unknown status came from the call rather than from a pre-check. */
 private attempted(room:Room,a:ArchiveIntent){for(let i=room.events.length-1;i>=0;i--){const e=room.events[i];if(!('archive_id' in e)||e.archive_id!==a.id)continue;if(e.event==='session_archive_attempted')return true;if(e.event==='session_archive_intended'||e.event==='session_archive_retried')return false;}return false;}
 async run(room:Room){return this.resources.run('resources',async()=>{
  // R01: unreadable settings pause the whole pass — no host archive call, no new intent (including
  // the workspace intent queued after a success), and no status event. Existing intents keep their
  // state and resume on the next readable pass, where the normal backoff still applies.
  const prefs=readSessionPreferencesForRuntime();if(prefs.error)return;
  if(room.readOnlyReason)return;if(!room.state.closed)this.collectWith(room,prefs.values.archive);
  for(const a of [...(room.state.controller!.archives??[])]){
   if(a.status==='success'||a.status==='failed'){this.retries.delete(a.id);continue;}
   if(!this.due(room,a))continue;
   let verified:AgentBrief|null=null;
   if(a.kind==='workspace'){
    if(a.status==='sending'||a.status==='unknown'&&this.attempted(room,a)){this.finish(room,a,'unknown','工作区归档结果不明，请在原生页核对后手动重试');continue;}
    if(a.status==='unknown')continue;
    const blocked=await this.workspace(room,a);if(blocked){this.finish(room,a,blocked.status,blocked.reason);continue;}
   }else{
    let meta:AgentBrief|null;try{meta=await this.adapter.agentMetadata(a.target);}catch(error){this.finish(room,a,'deferred','元数据核对失败：'+String(error));continue;}
    if(meta?.archivedAt){this.finish(room,a,'success','元数据确认已归档');this.queueWorkspace(room,a,meta);continue;}
    if(a.status==='sending'||a.status==='unknown'){this.finish(room,a,'unknown','调用结果不明，元数据尚未确认已归档；可手动重试');continue;}
    if(!meta){this.finish(room,a,'deferred','目标会话元数据不存在，保留');continue;}
    verified=meta;const reason=this.guard(room,a,meta);if(reason){this.finish(room,a,'deferred',reason);continue;}
   }
   room.append({event:'session_archive_attempted',archive_id:a.id});
   try{if(a.kind==='agent')await this.adapter.archive(a.target);else await this.adapter.archiveWorkspace(a.target);this.finish(room,a,'success','宿主接受归档');if(a.kind==='agent'&&verified)this.queueWorkspace(room,a,verified);}
   catch(error){const reason=String(error);this.finish(room,a,/unknown|timeout|connection|disconnected/i.test(reason)?'unknown':'failed',reason);continue;}
   // 0.14.3 r1 (RV04): project cleanup is a separate effect with its own backoff — a failure here
   // must not rewrite an archive that already succeeded.
   if(a.kind==='workspace')try{await this.projects?.sweep(room);}catch{/* cleanup retries on its own backoff */}
  }
 });}
 private queueWorkspace(room:Room,a:ArchiveIntent,meta:AgentBrief){const line=room.state.controller!.lines.find(l=>l.id===a.lineId),r=line?.rounds.find(r=>r.n===a.round);if(line&&r?.ownedWorkspace&&r.workspaceId&&(meta.workspaceId===r.workspaceId||!meta.workspaceId))this.intend(room,a.principle,line,r,r.workspaceId,a.triggerNotice,'workspace');}
 async retry(room:Room,id:string,requestId:string){
  // R01: a muted retry would look like nothing happened; surface the same cause instead and write nothing.
  const prefs=readSessionPreferencesForRuntime();
  if(prefs.error)throw Error(`${prefs.error}归档暂停中，修好设置后再重试。`);
  const a=room.state.controller!.archives?.find(a=>a.id===id);if(!a||!['failed','unknown','deferred'].includes(a.status))throw Error('没有可重试的归档意图');room.append({event:'session_archive_retried',archive_id:id,actor:'host',request_id:requestId});this.retries.delete(id);this.gitChecks.delete(a.target);await this.run(room);
 }
}
