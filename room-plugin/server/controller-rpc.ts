import {createHash} from 'node:crypto';
import {attentionEntries} from '../shared/core/attention-list.ts';
import {previewArtifact,ARTIFACT_DENIED} from './artifact-preview.ts';
import type {ArtifactPreview} from '../shared/core/artifacts.ts';
import {requestFingerprint} from '../shared/core/client-cache.ts';
import type { ControllerCreateSpec } from './controller.ts';
import { ControllerService } from './controller.ts';
import { controllerLine, type ControllerRules, type DispatchInput } from '../shared/core/controller.ts';
import { buildControllerView, type ControllerView } from '../shared/core/controller-view.ts';
import { readControllerResult } from './controller-result.ts';
import {agentRoomEntry,providerDisplayName,hostProviderPolicy} from '../shared/core/provider-policy.ts';
import {projectAttention} from '../shared/core/controller-attention.ts';
import { SendQueue } from './send-queue.ts';
import { readSessionPreferencesForRuntime } from './session-preferences.ts';

type ActInput = { requestId: string; roomId: string; action: string; baseSeq: number; payload: Record<string, unknown> };
type ActResult = { ok: boolean; seq: number | null; error: string | null; code: string | null; duplicate: boolean; result?: Record<string, unknown> };
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
export class ControllerRpc {
  readonly service: ControllerService;
  private readonly queue = new SendQueue();
  private readonly creating=new Map<string,string>();
  private readonly inFlight=new Map<string,{fingerprint:string;promise:Promise<ActResult>}>();
  constructor(service: ControllerService) { this.service = service; }
  retryDerived(roomId:string) {
    const room=this.service.store.get(roomId);
    return room?.state.controller?room.retryDerived():{ok:false,error:'总控房间不存在'};
  }
  /** 0.13.2 C09: binding check only. The client reads the room view once through room.get, so no full projection here. */
  async panel(context:{agentId:string;workspaceId:string}) {
    const agents=await this.service.adapter.listAgents(),agent=agents.get(context.agentId);
    const empty={context,binding:null,view:null,error:null};
    if(!agent||agent.archivedAt)return {...empty,error:'会话不存在或已归档'};
    if(agent.workspaceId!==context.workspaceId)return {...empty,error:'会话与工作区不匹配'};
    for(const room of this.service.store.rooms.values()){
      const c=room.state.controller;if(!c||room.state.closed)continue;
      const line=c.lines.find(l=>l.rounds.some(r=>r.agentId===context.agentId));
      if(c.agentId!==context.agentId&&!line)continue;
      return {context,binding:{roomId:room.id,role:c.agentId===context.agentId?'controller':'participant',lineId:line?.id??null,controllerAgentId:c.agentId,workspaceId:c.workspaceId},view:null,error:null};
    }
    return empty;
  }
  createResult(requestId:string,fingerprint:string){
    const hash=createHash('sha256').update(fingerprint).digest('hex'),room=[...this.service.store.rooms.values()].find(r=>r.events.some(e=>e.event==='room_created'&&e.request_id===requestId));
    const complete=room?.events.find(e=>e.event==='controller_rpc_completed'&&e.request_id===requestId&&e.action==='create');
    if(complete?.event==='controller_rpc_completed'){if(complete.fingerprint!==hash)throw Error('原请求编号的参数不一致');return {status:'completed' as const,reply:complete.reply.result??null,error:null};}
    if(this.creating.has(requestId)){if(this.creating.get(requestId)!==hash)throw Error('原请求编号的参数不一致');return {status:'in-progress' as const,reply:null,error:null};}
    return {status:room?'partial' as const:'missing' as const,reply:null,error:null};
  }
  async create(input:{requestId:string;spec:ControllerCreateSpec}){
    const fingerprint=requestFingerprint('create',input.spec as unknown as Record<string,unknown>,0),hash=createHash('sha256').update(fingerprint).digest('hex');let owns=false;
    try{const found=this.createResult(input.requestId,fingerprint);if(found.status==='completed')return {...found.reply,duplicate:true} as unknown as {ok:boolean;roomId:string|null;recordDir:string|null;error:string|null;code:string|null;duplicate:boolean};if(found.status==='in-progress')return {ok:false,roomId:null,recordDir:null,error:'建房请求仍在执行',code:'unconfirmed',duplicate:true};
      this.creating.set(input.requestId,hash);owns=true;const existed=found.status==='partial',room=await this.service.create({...input.spec,requestId:input.requestId}),result={ok:true,roomId:room.id,recordDir:room.recordDir,error:null,code:null,duplicate:existed};
      if(!room.events.some(e=>e.event==='controller_rpc_completed'&&e.request_id===input.requestId))room.append({event:'controller_rpc_completed',request_id:input.requestId,action:'create',fingerprint:hash,reply:{ok:true,seq:room.state.lastSeq+1,error:null,code:null,duplicate:existed,result}});return result;
    }catch(error){const room=[...this.service.store.rooms.values()].find(r=>r.events.some(e=>e.event==='room_created'&&e.request_id===input.requestId));return {ok:false,roomId:room?.id??null,recordDir:room?.recordDir??null,error:room?'建房结果未确认，请沿用原请求编号重试：'+message(error):message(error),code:room?'unconfirmed':'rejected',duplicate:false};}
    finally{if(owns&&this.creating.get(input.requestId)===hash)this.creating.delete(input.requestId);}
  }
  async get(roomId: string): Promise<{ view: ControllerView | null; error: string | null; worker: string }> {
    const room = this.service.store.get(roomId);
    if (!room?.state.controller) return { view: null, error: '总控房间不存在', worker: this.service.health().text };
    const agents=await this.service.adapter.listAgents();
    const live=room.state.controller.agentId?agents.get(room.state.controller.agentId):undefined;
    const runtime=readSessionPreferencesForRuntime(),prefs=runtime.values,stuckMs=prefs.stuckMinutes*60000,archiveController=runtime.error?false:prefs.archive.controller;
    const view=buildControllerView(room.state, room.events, live, this.service.health(roomId),Date.now(),agents,{stuckMs,archiveController});view.rules=await this.service.viewRules(room);
    return { view, error: null, worker: this.service.health().text };
  }
  summary(roomId: string) {
    const room = this.service.store.get(roomId)!, c = room.state.controller!, active = c.lines.filter(l => !l.done);
    const waitingFor = c.archived ? '换一个总控' : c.pending.some(p => p.decision === null) ? '待同意' : active.some(l => l.rounds.at(-1)?.phase === 'interrupted') ? '被打断' : active.some(l => l.rounds.at(-1)?.processes.length || l.rounds.at(-1)?.processError) ? '残留进程' : c.notices.some(n => n.status === 'unknown') ? '送达不明' : null;
    const attentionCount=this.service.attentionView(room).count;
    return { attentionCount,kind: 'controller', roomId, shortName: room.state.shortName, template: 'room', legacy: false, updatedAt: room.state.lastTs, closed: room.state.closed?.outcome ?? null, waitingFor: room.state.closed ? null : waitingFor, status: { label: room.state.closed ? '已结束' : waitingFor ?? '总控', tone: waitingFor ? 'attn' : active.length ? 'active' : 'neutral' }, participants: ['总控'], providers: c.provider ? [c.provider] : [], projectDir: room.state.projectDir, projectName: room.state.projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop(), relays: 0, tasks: c.lines.length, openTaskN: active[0]?.n ?? null, archivedAt: null };
  }
  async entries(){
    const agents=await this.service.adapter.listAgents(),entries:Record<string,unknown>[]=[];
    for(const room of this.service.store.rooms.values()){
      const c=room.state.controller;if(!c||room.state.closed)continue;
      // F4-m2: the pill label counts what the panel title counts.
      const view=buildControllerView(room.state,room.events,c.agentId?agents.get(c.agentId):undefined,this.service.health(room.id),Date.now(),agents),count=view.waitingCount??projectAttention(c,agents).count,popoverCount=attentionEntries(view).length;
      for(const agent of agents.values()){if(agent.archivedAt||!agent.workspaceId)continue;const entry=agentRoomEntry(room.state,agent.id,count);if(entry)entries.push({...entry,agentId:agent.id,workspaceId:agent.workspaceId,controllerAgentId:c.agentId,controllerWorkspaceId:c.workspaceId,attentionCount:count,popoverCount,controllerWarning:!!c.silence?.banner});}
    }
    return {entries,workspaces:await this.service.adapter.listWorkspaces()};
  }
  async options() {
    try { const [workspaces, agents, providers] = await Promise.all([this.service.adapter.listWorkspaces(), this.service.adapter.listAgents(), this.service.adapter.providerOptions()]); const availability=hostProviderPolicy(providers.map(p=>p.id),await this.service.providerPolicy());await Promise.all(providers.map(async p=>{try{if('unavailableReason' in p){if(p.unavailableReason)throw Error(p.unavailableReason);}else await this.service.adapter.assertProvider(p.id);}catch(error){availability[p.id]={...availability[p.id],controller:false,task:false,controllerReason:message(error),taskReason:message(error),unavailableReason:message(error)};}})); const capabilities: import('../shared/core/templates.ts').CapabilityTable = {version:1,userConfig:{},providers:Object.fromEntries(providers.map(p=>[p.id,{label:this.service.catalog.capabilities?.providers[p.id]?.label ?? providerDisplayName(p.id),aliases:[]}])) ,entries:providers.flatMap(p=>p.modes.map(m=>({provider:p.id,mode:m.id,label:`${providerDisplayName(p.id)} · ${m.label}`,write:m.planning?'readonly' as const:'unknown' as const,resume:'native' as const,defaultFor:[],env:{},note:null,recorderNote:null})))}; return {availability,rulesDefaults:await this.service.initialRules(true) as unknown as Record<string,unknown>,workspaces, capabilities:capabilities as unknown as Record<string,unknown>, agents: [...agents.values()].filter(a => !a.archivedAt).map(a => ({ id: a.id, title: a.title, provider: a.provider, cwd: a.cwd, workspaceId: a.workspaceId, updatedAt: a.updatedAt, status: a.live ? a.status : '本周期未观察' })), error: null }; }
    catch (error) { return {availability:await this.service.providerPolicy(),rulesDefaults:null,workspaces: [], agents: [], capabilities:null, error: message(error) }; }
  }
  async preview(roomId: string, input: DispatchInput) {
    try { const room = this.service.store.get(roomId); if (!room?.state.controller) throw Error('总控房间不存在'); const verified = await this.service.validateDispatch(room, input); await this.service.checkConfig(verified.config.provider, verified.config); return { ok: true, sheet: { input, config: verified.config, brief: verified.brief, workdir: verified.workdir, inline: verified.inline, checks: ['副本不是主工作区', '目录存在、真实路径没有重叠', '档位和模型参数可用', '名额在派出时再次核对'], approval: verified.config.approval }, error: null }; }
    catch (error) { return { ok: false, sheet: null, error: message(error) }; }
  }
  detail(roomId: string, id: string, n?: number) {
    const room = this.service.store.get(roomId), line = room?.state.controller && controllerLine(room.state.controller, id), round = line?.rounds.find(r => r.n === (n ?? line.rounds.at(-1)?.n));
    if (!room || !line || !round) return { ok: false, detail: null, error: '任务线或轮次不存在' };
    const file = readControllerResult(line.workdir, round.role, round.startedAt ?? round.plannedAt);
    return { ok: true, detail: { line: line.id, round: round.n, checks: round.checks, report: round.report, verdict: round.verdict, file }, error: null };
  }
  artifact(roomId:string,id:string,n:number,relative:string):{ok:boolean;file:ArtifactPreview|null;error:string|null}{
    try{
      const room=this.service.store.get(roomId),line=room?.state.controller&&controllerLine(room.state.controller,id),checked=room?.events.findLast(e=>e.event==='round_checked'&&e.line_id===line?.id&&e.round===n);
      if(!line||checked?.event!=='round_checked')throw Error(ARTIFACT_DENIED);
      return {ok:true,file:previewArtifact(line.workdir,checked.result_path,relative),error:null};
    }catch(error){const code=(error as NodeJS.ErrnoException).code;return {ok:false,file:null,error:code==='ENOENT'||code==='ENOTDIR'?'文件不存在：'+relative:message(error)};}
  }
  requestResult(roomId:string,requestId:string,fingerprint:string){
    const room=this.service.store.get(roomId),hash=createHash('sha256').update(fingerprint).digest('hex'),key=JSON.stringify([roomId,requestId]);
    if(!room?.state.controller)throw Error('总控房间不存在');
    const complete=room.events.find(e=>e.event==='controller_rpc_completed'&&e.request_id===requestId);
    if(complete?.event==='controller_rpc_completed'){if(complete.fingerprint!==hash)throw Error('原请求编号的参数不一致');return {status:'completed' as const,reply:{...complete.reply} as Record<string,unknown>,error:null};}
    const active=this.inFlight.get(key);if(active){if(active.fingerprint!==hash)throw Error('原请求编号的参数不一致');return {status:'in-progress' as const,reply:null,error:null};}
    return {status:room.events.some(e=>e.request_id===requestId)?'partial' as const:'missing' as const,reply:null,error:null};
  }
  async act(input:ActInput):Promise<ActResult>{
    const fingerprint=requestFingerprint(input.action,input.payload,input.baseSeq),hash=createHash('sha256').update(fingerprint).digest('hex'),key=JSON.stringify([input.roomId,input.requestId]);
    const room=this.service.store.get(input.roomId),complete=room?.events.find(e=>e.event==='controller_rpc_completed'&&e.request_id===input.requestId);
    if(complete?.event==='controller_rpc_completed')return complete.fingerprint===hash?{...complete.reply,duplicate:true}:{ok:false,seq:room!.state.lastSeq,error:'原请求编号的参数不一致',code:'rejected',duplicate:false};
    const active=this.inFlight.get(key);if(active)return active.fingerprint===hash?{...await active.promise,duplicate:true}:{ok:false,seq:room?.state.lastSeq??null,error:'原请求编号的参数不一致',code:'rejected',duplicate:false};
    const promise=this.apply(input,hash);this.inFlight.set(key,{fingerprint:hash,promise});try{return await promise;}finally{if(this.inFlight.get(key)?.promise===promise)this.inFlight.delete(key);}
  }
  private async apply(input:ActInput,fingerprint:string):Promise<ActResult>{
    return this.queue.run(input.roomId, async () => {
      const room = this.service.store.get(input.roomId);
      if (!room?.state.controller) return { ok: false, seq: null, error: '总控房间不存在', code: 'not_found', duplicate: false };
      const reply:ActResult=await(async()=>{
      const prior = room.events.find(e => e.request_id === input.requestId && e.event !== 'command_accepted');
      if(prior?.event==='dispatch_decided'&&room.state.controller!.pending.find(p=>p.id===prior.pending_id)?.invalidationReason)return {ok:false,seq:room.state.lastSeq,error:'同意后内容改了，请重新确认',code:'rejected',duplicate:true};
      if(prior?.event==='delivery_next_requested'){
        try{const planned=room.events.find(e=>e.event==='round_planned'&&e.command_id===input.requestId),line=room.state.controller!.lines.find(l=>l.id===prior.line_id);
          if(planned?.event==='round_planned'&&line){const round=line.rounds.find(r=>r.n===planned.round)!;if(!round.sent)this.service.kickRound(room,line,round);return {ok:true,seq:room.state.lastSeq,error:null,code:null,duplicate:true,result:{line:line.id,agentId:round.agentId,status:round.sent?round.phase:'dispatching',receipt:round.receipt??null}};}
          const result=await this.service.deliveryNext(room,prior.line_id,prior.round,prior.step,prior.reason,input.baseSeq,input.requestId,String(input.payload.tier??''),String(input.payload.model??''));return {ok:true,seq:room.state.lastSeq,error:null,code:null,duplicate:true,result:{...result}};
        }catch(error){return {ok:false,seq:room.state.lastSeq,error:message(error),code:'unconfirmed',duplicate:true};}
      }
      // R02: a retried task action re-queues the notice its first try may have lost.
      if(prior&&input.action==='question-answer'){
        try{await this.service.answerQuestion(room,String(input.payload.question??''),String(input.payload.key??''),input.requestId);return {ok:true,seq:room.state.lastSeq,error:null,code:null,duplicate:true};}
        catch(error){return {ok:false,seq:room.state.lastSeq,error:message(error),code:'unconfirmed',duplicate:true};}
      }
      if(prior&&input.action==='task'){
        try{const p=input.payload,text=(key:string)=>typeof p[key]==='string'?p[key] as string:'';return {ok:true,seq:room.state.lastSeq,error:null,code:null,duplicate:true,result:{...await this.service.hostTask(room,text('op'),{task:text('task'),stage:text('stage'),revision:Number(p.revision),title:text('title'),reason:text('reason')},input.requestId)}};}
        catch(error){return {ok:false,seq:room.state.lastSeq,error:message(error),code:'unconfirmed',duplicate:true};}
      }
      if (prior && !['finish','restart-controller'].includes(input.action)) {
        if (prior.event === 'dispatch_decided' && prior.approved && room.state.controller!.pending.find(p=>p.id===prior.pending_id)?.decision===true && !room.events.some(e => e.event === 'round_planned' && e.command_id === input.requestId)) {
          const pending = room.state.controller!.pending.find(p => p.id === prior.pending_id)!;
           try { const result = await this.service.dispatch(room, pending.input, pending.config, input.requestId,pending.id); return { ok: true, seq: room.state.lastSeq, error: null, code: null, duplicate: true, result: { ...result } }; }
          catch (error) { return { ok: false, seq: room.state.lastSeq, error: message(error), code: 'unconfirmed', duplicate: true }; }
        }
        return { ok: true, seq: room.state.lastSeq, error: null, code: null, duplicate: true, ...(prior.event === 'processes_killed' ? { result: { killed: prior.pids, exited: prior.exited??[], failed: prior.failed } } : {}) };
      }
      try {
        room.assertWritable();
        if(input.action==='archive-retry'){await this.service.sessionArchiver.retry(room,String(input.payload.archiveId??''),input.requestId);return {ok:true,seq:room.state.lastSeq,error:null,code:null,duplicate:false};}
        if (room.state.closed) return { ok: input.action === 'finish', seq: room.state.lastSeq, error: input.action === 'finish' ? null : '房间已结束', code: input.action === 'finish' ? null : 'rejected', duplicate: input.action === 'finish' };
        const p = input.payload, text = (key: string) => typeof p[key] === 'string' ? p[key] as string : '';
        let result: Record<string, unknown> | undefined;
        if (['dispatch', 'rework', 'review', 'resume', 'restart', 'stop', 'done', 'abandon'].includes(input.action)) {
          const options: Record<string, string | boolean> = {}; for (const [key, value] of Object.entries(p)) if (typeof value === 'string' || typeof value === 'boolean') options[key] = value;
          // 0.15: the host does not name a stage; rework / restart / review follow the task to its current stage.
          if (['rework', 'restart', 'review'].includes(input.action) && !options.task) { const stage = this.service.hostStage(room, text('line')); if (stage) options.task = stage; }
          const out = await this.service.command({ requestId: input.requestId, roomId: room.id, command: input.action, line: text('line') || null, options, callerId: null });
          if (out.ok && ['rework', 'restart', 'review', 'stop', 'resume'].includes(input.action) && !out.duplicate) {
            const label = { rework: '用户要求返工', restart: '用户要求重新开始', review: '用户要求开终验', stop: '用户已停止任务线', resume: '用户已续接任务线' }[input.action as 'rework' | 'restart' | 'review' | 'stop' | 'resume']!;
            this.service.queueSystem(room, `${out.line ? out.line + ' ' : ''}${label}${input.action === 'rework' && text('note') ? `：${text('note')}` : ''}`);
          }
          return { ok: out.ok, seq: room.state.lastSeq, error: out.error ?? null, code: out.ok ? null : out.status, duplicate: out.duplicate ?? false, result: { ...out } };
        }
        switch (input.action) {
          case 'question-answer':await this.service.answerQuestion(room,text('question'),text('key'),input.requestId);break;
          case 'rules': { this.service.assertRulesVersion(room, p.rulesSeq); const changes = await this.service.changeRules(room, p.rules as ControllerRules, null, input.baseSeq, input.requestId, p.rulesSeq as number); // F4-I3: saving without a change tells nobody.
          if (changes.length) this.service.queueSystem(room, `主持人改了规则表：${changes.join('；')}`); break; }
          case 'approve': case 'reject': { const r = await this.service.decide(room, text('pendingId'), input.action === 'approve', text('reason'), input.baseSeq, input.requestId); result = { ...r }; if (r.ok === false) return { ok: false, seq: room.state.lastSeq, error: r.error ?? '决定未生效', code: r.status, duplicate: false, result }; break; }
          case 'approve-batch': result={...await this.service.decideBatch(room,text('batchId'),input.requestId)};if(result.ok===false)return {ok:false,seq:room.state.lastSeq,error:String(result.error??'部分派活未确认，请逐项核对'),code:String(result.status),duplicate:false,result};break;
          case 'pending-retry': result={...await this.service.retryPending(room,text('pendingId'))};break;
          case 'retry-dispatch': result={...await this.service.retryDispatch(room,text('line'))};break;
          case 'say': this.service.queueHost(room, text('text'), input.requestId); break;
          case 'restart-controller':result={...await this.service.restartController(room,input.requestId,Number(p.pendingCount),p.acknowledged===true,input.baseSeq)};break;
          case 'send-now': result = { ...await this.service.deliver(room, { force: true, acknowledged: p.acknowledged === true, pendingCount: Number(p.pendingCount), requestId: input.requestId }) }; if (!result.sent) throw Error(String(result.reason)); break;
          case 'bind': await this.service.bind(room, text('agentId'), room.state.controller!.workspaceId ?? room.state.controller!.plan?.workspaceId ?? '', false, 'existing', input.requestId); break;
          case 'regive': this.service.resetIntro(room, '主持人重给开场信息', input.requestId); break;
          case 'kill': if (!Array.isArray(p.pids) || !p.pids.length || p.pids.some(v => !Number.isSafeInteger(v) || Number(v) <= 0)) throw Error('请选择已列出的进程'); result = { ...await this.service.killProcesses(room, text('line'), p.pids as number[], input.requestId) }; break;
          case 'notice-decision': this.service.assertBase(room, input.baseSeq); if (!['retry', 'delivered'].includes(text('decision'))) throw Error('送达决定无效'); this.service.decideNotice(room, text('noticeId'), text('decision') as 'retry' | 'delivered', input.requestId); break;
          case 'archive-line': await this.service.archiveCompletedLine(room,text('line')); break;
          case 'confirm-processes-clear': await this.service.confirmProcessesClear(room, text('line'), p.acknowledged === true, input.requestId); break;
          case 'delivery-review':case 'delivery-rework':result={...await this.service.deliveryNext(room,text('line'),Number(p.round),input.action==='delivery-review'?'review':'rework',text('reason'),input.baseSeq,input.requestId,text('tier'),text('model'),p['new-session']===true)};break;
          case 'pause':case 'unpause':await this.service.setPaused(room,input.action==='pause',input.baseSeq,input.requestId);break;
          case 'task': result={...await this.service.hostTask(room,text('op'),{task:text('task'),stage:text('stage'),revision:Number(p.revision),title:text('title'),reason:text('reason')},input.requestId)};break;
          case 'finish': await this.service.finishRoom(room, p.archive !== false, input.requestId); break;
          default: throw Error('操作不存在');
        }
        return { ok: true, seq: room.state.lastSeq, error: null, code: null, duplicate: result?.duplicate===true, ...(result ? { result } : {}) };
      } catch (error) { return { ok: false, seq: room.state.lastSeq, error: message(error), code: room.events.some(e => e.request_id === input.requestId) ? 'unconfirmed' : 'rejected', duplicate: false }; }
      })();
      // R01: after room_closed the ledger only takes the finish and archive-retry receipts.
      if(reply.ok&&room.state.closed&&!['finish','archive-retry'].includes(input.action))return reply;
      if(reply.ok){const saved={...reply,seq:room.state.lastSeq+1};room.append({event:'controller_rpc_completed',request_id:input.requestId,action:input.action,fingerprint,reply:saved});return saved;}return reply;
    });
  }
}
