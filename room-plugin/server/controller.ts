import {silenceCandidate} from '../shared/core/controller-silence.ts';
import {ASK_USAGE,questionSpec,askedNote,answeredText} from '../shared/core/questions.ts';
import {hostErrorText} from '../shared/core/host-error.ts';
import {queuedReportCount} from '../shared/core/controller-presentation.ts';
import {collectGitFacts} from './git-facts.ts';
import {gitFactsLabel} from '../shared/core/git-facts.ts';
import {callerFact,callerLabel} from '../shared/core/caller-fact.ts';
import {SessionArchiver} from './session-archiver.ts';
import {ProjectCleanup} from './project-cleanup.ts';
import {readSessionPreferencesForRuntime,type RuntimeSessionPreferences} from './session-preferences.ts';
import {renderSessionName,shanghaiDate} from '../shared/core/session-preferences.ts';
import type {DispatchReceipt} from '../shared/core/dispatch-receipt.ts';
import {notificationEnvelope} from '../shared/core/notification-display.ts';
import {openingEnvelope} from '../shared/core/opening-display.ts';
import {scanReport,quoteReport,type InjectionRule} from '../shared/core/report-injection.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';
// Controller rooms own only mechanics. Judging tasks belongs to the controller model.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { classifySendError, type ControllerAdapter, type AgentBrief } from './adapter/paseo.ts';
import type { Catalog } from './config.ts';
import { dataHome, guardSettings, recordDirFor } from './config.ts';
import { Room, RoomStore, writeAtomic, readPrefs, sha256 } from './store.ts';
import { gitStatusDigest, checkControllerResult, readControllerResult } from './controller-result.ts';
export { gitStatusDigest } from './controller-result.ts';
import { realpathOrVanished } from './realpath.ts';
import { SendQueue } from './send-queue.ts';
import { finalizeEvent, type SessionConfig } from '../shared/core/record.ts';
import { newControllerRules, applyTierOverrides, POLICY_LABELS, controllerLine, currentRound, linePhase, isActiveRound, resolveTier, resolveTierTrace, roundElapsed, ruleChanges, OBSERVATION_EVENTS, type DispatchStep, type ControllerLine, type ControllerRound, type DispatchInput, type RoundRole, type TierRule, type ControllerRules, type ControllerState, type ControllerNotice, type ControllerCommandInput, type ControllerCommandResult } from '../shared/core/controller.ts';
import {LINE_VIEW_LABEL} from '../shared/core/controller-view.ts';
import {parsePlan,validatePlanChange,stageReady} from '../shared/core/execution-plan.ts';
import {TASK_ACTIONS,TASK_ACTION_ERROR,TASK_USAGE,taskLine,taskIdOfStage,latestActiveStage,skippedStageNote,findTask,findStage,stageIds,stageIndexOf,isLastStage,checkTitle,checkStageNames,checkNote,checkReason,type ControllerTask,type TaskAction} from '../shared/core/tasks.ts';
import {DeliveryGate} from './delivery-gate.ts';
import {projectAttention} from '../shared/core/controller-attention.ts';
import { providerTransport } from '../shared/core/transport.ts';
import {DEFAULT_PROVIDER_POLICY,controllerBypass,providerChoice,controllerModelChoice,taskModelChoice,taskModelError,blockedGrokModel,type ProviderPolicyTable} from '../shared/core/provider-policy.ts';
import {tierDisplayName} from '../shared/core/controller-presentation.ts';
import { checkSessionConfig, shapeModelList } from '../shared/core/models.ts';
import { MAIN_GIT_CHECK, checkDisplayName } from '../shared/core/check-names.ts';
import {controllerSettings} from '../shared/controller-settings.ts';

// 0.18 presets: r1 invalidated preparation is a deferred delivery, not a send failure.
class NoticePreparationChanged extends Error {}

// 0.19 perf: share settings reads without letting an invalidated in-flight reply repopulate the cache.
export class SettingsSnapshot<T>{
 private cached:{at:number;promise:Promise<T>}|null=null;
 private read:()=>Promise<T>;private clock:()=>number;
 constructor(read:()=>Promise<T>,clock=()=>Date.now()){this.read=read;this.clock=clock;}
 invalidate(){this.cached=null;}
 async get(fresh=false):Promise<T>{
  if(fresh)return this.read();
  if(!this.cached||this.clock()-this.cached.at>=30000){
   const promise=this.read();this.cached={at:this.clock(),promise};
   void promise.catch(()=>{if(this.cached?.promise===promise)this.cached=null;});
  }
  return structuredClone(await this.cached.promise);
 }
}

export interface ControllerCreateSpec {
  shortName: string; projectDir: string; workspaceId?: string; recordDir?: string; requestId?: string;rules?:ControllerRules;firstMessage?:string;
  /** 0.15: false keeps the pre-任务台 behaviour (dispatch without --task); rooms created from the panel always enable it. */
  tasks?: boolean;
  controller: { source: 'existing'; agentId: string;switchBypass?:boolean } | ({ source: 'new'; provider: string } & SessionConfig);
}
/**
 * Compare key for a directory. Only a directory that no longer exists (ENOENT/ENOTDIR — a workspace
 * the host still lists after its folder was deleted, an old line's folder) compares by its resolved
 * path instead of failing; 0.14.3 (R02): any other realpath failure propagates, because an
 * unverifiable path must never pass overlap checks on a literal string compare. Callers that need
 * the directory to exist check that first.
 */
export function canonicalDirectory(dir: string): string {
  return realpathOrVanished(dir).replace(/[\\/]+$/, '').toLowerCase();
}
export interface LineResult { ok: boolean; line: string | null; agentId: string | null; status: string;receipt?:DispatchReceipt|null; pendingId?: string; residualCount?: number; reason?: string;approved?:boolean;duplicate?:boolean;error?:string;note?:string;decidedAt?:string|null }
/** C02: a round whose dispatch intent is durable but neither sent nor aborted (nor stopped). */
function dispatchInFlight(round: ControllerRound | undefined): boolean { return !!round && !round.sent && !round.aborted && !['canceled', 'stopped'].includes(round.phase); }
/** An absent current session is not proof it stopped. Historical sessions were checked
 * before replacement; only an unsettled current round needs this absence guard. */
function lineHasUnsettledExecution(line:ControllerLine,agents:Map<string,AgentBrief>):boolean {
 const latest=currentRound(line);
 return line.rounds.some(round=>{
  if(round.processes.length||round.processError)return true;
  if(!round.agentId)return false;
  const agent=agents.get(round.agentId);
  if(agent)return (agent.rawStatus??agent.status)==='running'||!!agent.activeTurnId||!!agent.pendingPermissions.length;
  return round===latest&&!round.aborted&&!round.endedAt&&!line.archivedAgents.includes(round.agentId);
 });
}
/** I1 (0.13.2): the reason recorded when the host stops a round whose session exists but whose task was never sent. */
const STOPPED_UNSENT = '主持人停止，任务未发出';
const WORK_SCOPE_NOTE = '所有主动写入（包括测试输出、日志和临时文件）只能位于任务单允许的工作目录内；不要重定向到 /tmp、%TEMP% 或系统临时目录。需要临时文件时先在允许范围内建目录。若工具已经越界写入，立即停止继续操作，在回报中如实写明路径、内容和所需处理，不擅自清理目录外文件。';
// O05: the judgement cue belongs to delivery, not to every queued result; strip old copies before adding one.
const JUDGEMENT_NOTE = '上述是机械核对事实，是否通过、返工或收尾请由总控判断。';
const JUDGEMENT_LINE = /(^|\n)上述是机械核对事实，是否通过、返工或收尾请由总控判断。\s*$/;
function endsWithJudgementLine(text: string): boolean { return JUDGEMENT_LINE.test(text); }
function withoutJudgement(text: string): string {
  let body = text;
  while (endsWithJudgementLine(body)) body = body.replace(JUDGEMENT_LINE, '');
  return body;
}
function withJudgement(text: string): string { const body = withoutJudgement(text); return body ? `${body}\n\n${JUDGEMENT_NOTE}` : JUDGEMENT_NOTE; }
/** O05: host/system batches do not get the mechanical-check sentence; result/interrupted ones (and legacy copies) do. */
function needsJudgement(members: readonly { kind: string; text: string }[]): boolean {
  return members.some(n => n.kind === 'result' || n.kind === 'interrupted' || endsWithJudgementLine(n.text));
}
/** 0.15: start of the reminder sent when the controller uses its own to-do tool instead of `task new`. */
export const TODO_REMINDER = '你刚用了自带的待办工具';
/** I1 (0.13.2): the host stopped this round (since its last resume), so its pending message must not go out. */
function stoppedBeforeSend(room: Room, line: ControllerLine, round: ControllerRound): boolean {
  if (['canceled', 'stopped'].includes(round.phase)) return true;
  const since = room.events.findLastIndex(e => e.event === 'round_resumed' && e.line_id === line.id && e.round === round.n);
  return room.events.some((e, i) => i > since && e.event === 'stop_requested' && e.line_id === line.id && e.round === round.n);
}
function containsDirectory(parent: string, child: string): boolean {
  const p = parent.replaceAll('\\', '/'), c = child.replaceAll('\\', '/');
  return c === p || c.startsWith(p + '/');
}
/**
 * LOCK ORDER (0.13.2, C01). Every SendQueue below is a lock. A code path may only wait for a
 * lock that ranks LOWER (later in this list) than every lock it already holds:
 *
 *   0. ControllerRpc `queue` per room                  (one host action at a time)
 *   1. engine `observation` queue, then `recovery`     (whole-plugin passes)
 *   2. `closing`    per room                           (finishRoom)
 *   3. `finishing`  per line                           (finishLine)
 *   4. `roomJobs`   per room                           (background dispatch job)
 *   5. `resources`  global                             (workspace/session/project side effects, SessionArchiver.run)
 *   6. `creating`   per round                          (dispatch stages, abandon)
 *   7. `stopping`   per line                           (stop, killProcesses)
 *   8. `sends`      per controller agent               (deliver, round send, setPaused)
 *   9. `planner`    'plans'                            (ledger planning)
 *  10. `checking`, `nativeTurns`                       (leaves; take no other lock)
 *
 * In particular nothing may hold `creating` and then wait for `resources`: record the intent
 * (round_aborted) inside `creating`, release it, then archive. Fire-and-forget jobs (kickRound)
 * do not count as waiting.
 *
 * Audited against this order (0.13.2): stop (stopping → planner; I1 adds no lock — it reads the
 * in-memory sendingRounds flag inside planner instead of waiting for `sends`), killProcesses (stopping),
 * done (planner, released → finishing → resources), finishRoom (closing → stopping/planner →
 * finishing → resources, each released before the next), restart/rework/review (no lock →
 * dispatch: resources → planner; the round job is fire-and-forget), ensureRound (creating,
 * released; then resources → creating → sends), setPaused (sends → planner), engine drive
 * (observation → resources → closing … → sends). Only abandon was inverted (fixed above).
 */
export class ControllerService {
  readonly adapter: ControllerAdapter;
  readonly store: RoomStore;
  readonly catalog: Catalog;
  readonly commandPath: string;
  private readonly planner = new SendQueue();
  private readonly creating = new SendQueue();
  private readonly sends = new SendQueue();
  /** I1 (0.13.2): rounds whose task send is in flight (`room/line/round`); set and checked without awaiting. */
  private readonly sendingRounds = new Set<string>();
  /** 0.15: to-do tool calls already seen; the live stream repeats a call as it runs and completes. */
  private readonly todoCalls = new Set<string>();
  private readonly nativeTurns = new SendQueue();
  private readonly commands = new Map<string, Promise<ControllerCommandResult>>();
  private readonly recovery = new SendQueue();
  private readonly checking = new SendQueue();
  private readonly stopping = new SendQueue();
  private readonly closing = new SendQueue();
  readonly resources = new SendQueue();
  readonly sessionArchiver:SessionArchiver;
  readonly projectCleanup:ProjectCleanup;
  private readonly finishing = new SendQueue();
  private readonly delivering = new Set<string>();
  private readonly roomJobs = new SendQueue();
  private readonly binding = new Set<string>();
  private readonly deliveryGate=new DeliveryGate();
  private readonly clock:()=>number;
  readonly providerPolicy:(fresh?:boolean)=>Promise<ProviderPolicyTable>;
  readonly tierSettings:(fresh?:boolean)=>Promise<TierRule[]|undefined>;
  private async assertRole(provider:string,role:"controller"|"task",policy?:ProviderPolicyTable){const choice=providerChoice(provider,role,policy??await this.providerPolicy(true));if(!choice.enabled)throw Error(`${provider}：${choice.reason}`);}
  private async assertTaskModel(provider:string,model:string|null,tier?:string,policy?:ProviderPolicyTable){
    const table=policy??await this.providerPolicy(true),providerState=providerChoice(provider,'task',table);
    if(blockedGrokModel(model))throw Error('Grok：余额已停用');
    if(!providerState.enabled)throw Error(`${provider}：${providerState.reason}`);
    if(!taskModelChoice(provider,model,table).enabled)throw Error(taskModelError(model,tier));
  }
  private async requireControllerModel(provider:string,model:string|null,resolveDefault=false):Promise<string|null>{
    const table=await this.providerPolicy(true);
    if(resolveDefault&&model===null&&table[provider]?.controllerModels!=null){
      const list=shapeModelList(await this.adapter.listModels(provider));
      if(list.error||!list.defaultModel)throw Error('主持人模型的默认值无法核实，请明确选择模型');
      model=list.defaultModel;
    }
    const choice=controllerModelChoice(provider,model,table);if(!choice.enabled)throw Error(`${provider}：${choice.reason}`);
    return model;
  }
  private attentionAgents=new Map<string,AgentBrief>();
  private phase: 'registered' | 'records_loaded' | 'connection_ready' | 'recovered' = 'registered';
  private observationError: string | null = null;
  private readonly roomErrors = new Map<string, {text:string;line?:string;round?:number}>();
  private prefError: string | null = null;
  private readonly activityWindows = new Map<string, {room: Room; line: ControllerLine; round: ControllerRound; flushed: number; pending: {action:string; at:string} | null}>();
  /** O03: last ledger seq per room already scanned for round_checked / round_interrupted events. */
  private readonly noticeScanSeq = new Map<string, number>();
  constructor(options: { adapter: ControllerAdapter; store: RoomStore; catalog: Catalog; commandPath: string;clock?:()=>number;providerPolicy?:(fresh?:boolean)=>Promise<ProviderPolicyTable>;tierSettings?:(fresh?:boolean)=>Promise<TierRule[]|undefined> }) {
    this.adapter = options.adapter; this.store = options.store; this.catalog = options.catalog; this.commandPath = options.commandPath;
    this.clock=options.clock??Date.now;
    this.projectCleanup=new ProjectCleanup(this.adapter,this.clock,(reason,roomId)=>this.reportError(reason,roomId));
    this.sessionArchiver=new SessionArchiver(this.adapter,this.store,this.resources,this.projectCleanup,this.clock);this.providerPolicy=options.providerPolicy??(async()=>DEFAULT_PROVIDER_POLICY);this.tierSettings=options.tierSettings??(async()=>undefined);
  }
  recordsLoaded(): void { if (this.phase === 'registered') this.phase = 'records_loaded'; }
  reportError(error: unknown, roomId?: string, scope?: {line:string;round:number}): void { const text = error instanceof Error ? error.message : String(error); if (roomId) this.roomErrors.set(roomId, {text,...scope}); else this.observationError = text; }
  /** B03: a corrupt settings file reads as defaults; the same cause is reported to the host once, not per room per tick. */
  private sessionPrefs(): RuntimeSessionPreferences {
    const read = readSessionPreferencesForRuntime();
    if (read.error !== this.prefError) { this.prefError = read.error; if (read.error) this.reportError(read.error); }
    return read;
  }
  /** F4-I4: a round-scoped room error lasts only while that round is still the line's failed round. */
  private roomError(roomId:string):string|null{const entry=this.roomErrors.get(roomId);if(!entry)return null;if(entry.line){const line=this.store.get(roomId)?.state.controller?.lines.find(l=>l.id===entry.line),round=line?currentRound(line):undefined;if(!line||line.done||!round||round.n!==entry.round||round.phase!=='error'){this.roomErrors.delete(roomId);return null;}}return entry.text;}
  // Observation-only records arrive every few seconds while sessions work; they change nothing the host decided on.
  assertBase(room: Room, baseSeq: number): void {
    if (baseSeq === room.state.lastSeq) return;
    let observedOnly = baseSeq < room.state.lastSeq;
    for (let i = room.events.length - 1; observedOnly && i >= 0 && room.events[i].seq > baseSeq; i--) observedOnly = OBSERVATION_EVENTS.has(room.events[i].event);
    if (!observedOnly) throw Error('房间已变化，请刷新后再提交');
  }
  assertRulesVersion(room: Room, rulesSeq: unknown): void {
    if (rulesSeq !== this.state(room).rulesSeq) throw Error('规则表已被改过，请载入当前规则后再改');
  }
  onCompaction(agentId: string): void { for (const room of this.store.rooms.values()) if (!room.readOnlyReason && !room.state.closed && room.state.controller?.agentId === agentId) this.resetIntro(room, '观察到压缩记录'); }
  health(roomId?: string) { const readonly=roomId ? this.store.get(roomId)?.readOnlyReason : null;return { phase: this.phase, ready: !readonly && this.phase === 'recovered' && this.adapter.connected(), text: readonly ? '房间只读' : this.phase === 'recovered' && this.adapter.connected() ? '就绪' : '恢复中', error: readonly ?? (roomId ? this.roomError(roomId) ?? this.observationError : this.observationError),...(roomId?{derived:this.store.get(roomId)?.getDerivedWarnings()??[]}:{} ) }; }
  private requireReady(): void { if (!this.health().ready) throw Error('插件恢复中，请稍后重试'); }
  observationLost(reason: string): void {
    this.deliveryGate.reset();
    this.observationError = reason; this.phase = 'records_loaded';
    for (const room of this.store.rooms.values()) if (!room.readOnlyReason && !room.state.closed && room.state.controller?.agentId) room.append({event:'controller_turn_missed',agent_id:room.state.controller.agentId,turn_id:'observation-gap-'+room.state.lastSeq,reason:'插件不在期间未读取对话；请到原生页看'});
    for (const room of this.store.rooms.values()) for (const line of room.state.controller?.lines ?? []) {
      const round = currentRound(line);
      if (!room.readOnlyReason && !line.done && round?.observationActive && isActiveRound(round)) room.append({ event: 'round_observation', line_id: line.id, round: round.n, observed: false, elapsed_ms: roundElapsed(round) });
    }
  }
  quiet(round: ControllerRound, now: number, room: Room): boolean { return this.health().ready && round.observationActive && !!round.observedSince && round.phase === 'running' && !round.waiting && now - Math.max(Date.parse(round.actionAt),Date.parse(round.observedSince)) > this.state(room).rules.policies.quietMs; }
  reconcileQuiet(room: Room, now = Date.now()): void {
    if(room.readOnlyReason)return;
    const root=room.events[0],legacyV1=root?.event==='room_created'&&root.protocol==='controller-1';
    // O03: the controller-1 legacy check used to scan the whole event array twice per line; compute it once.
    const upgrade=legacyV1?room.events.find(e=>e.event==='controller_protocol_upgraded'):undefined;
    const planned=legacyV1?new Set(upgrade?room.events.flatMap(e=>e.event==='round_planned'&&e.seq>upgrade.seq?[`${e.line_id}:${e.round}`]:[]):[]):null;
    for (const line of this.state(room).lines) {
      const round = currentRound(line); if (!round) continue;
      if(planned&&!planned.has(`${line.id}:${round.n}`))continue;
      if (!line.done && this.quiet(round,now,room)) {
        if (round.quietEpisode) continue;
        const episode = `${line.id}-r${round.n}-quiet-${round.actionAt}-${round.observedSince}`;
        room.append({event:'quiet_changed',line_id:line.id,round:round.n,episode,active:true});
        if (!this.state(room).notices.some(n=>n.id===episode)) room.append({event:'notice_queued',notice_id:episode,message_id:`dr-${sha256(room.id+episode)}`,line_id:line.id,round:round.n,kind:'system',text:`${line.id}「${line.title}」连续观察 ${Math.floor((now-Math.max(Date.parse(round.actionAt),Date.parse(round.observedSince!)))/1000)} 秒没有动静。最后动作：${round.action}（${round.actionAt}）。请到原生会话核对是否仍在跑长命令。`});
      } else this.withdrawQuiet(room,line,round);
    }
  }
  private withdrawQuiet(room: Room, line: ControllerLine, round: ControllerRound): void {
    const episode=round.quietEpisode; if (!episode) return;
    room.append({event:'quiet_changed',line_id:line.id,round:round.n,episode,active:false});
    const notice=this.state(room).notices.find(n=>n.id===episode);
    if (notice?.status==='queued' && !notice.prepared) room.append({event:'notice_withdrawn',notice_id:episode,reason:'实施会话已有新动作'});
  }
  async providerWaiting(agentId:string,wait:import('../shared/core/provider-wait.ts').ProviderWait|null,at:string):Promise<void>{
    if(!this.adapter.isLive(agentId)||!Number.isFinite(Date.parse(at)))return;
    for(const room of this.store.rooms.values())for(const line of room.state.controller?.lines??[]){const round=currentRound(line);if(room.readOnlyReason||room.state.closed||line.done||round?.agentId!==agentId)continue;if(JSON.stringify(round.waiting??null)===JSON.stringify(wait))continue;room.append({event:'round_provider_wait',line_id:line.id,round:round.n,wait});if(wait)this.withdrawQuiet(room,line,round);}
  }
  reconcileControllerSilence(room:Room,agents:Map<string,AgentBrief>):void{
    if(room.readOnlyReason||room.state.closed||!this.health().ready)return;const c=this.state(room),id=c.agentId;if(!id)return;const agent=agents.get(id),now=this.clock(),turn=agent?.activeTurnId??null,status=agent?(agent.rawStatus??agent.status):'closed',live=!!agent&&!agent.archivedAt&&status!=='closed';
    // Online means the host still has the session open. isLive() only says a turn was observed this daemon boot, which an idle or brand-new controller never has.
    if(!c.silence||c.silence.agentId!==id||turn!==c.silence.turnId||c.silence.status!==(live?status:'offline')){room.append({event:'controller_silence_observed',agent_id:id,since:agent?.activeTurnStartedAt&&Number.isFinite(Date.parse(agent.activeTurnStartedAt))?agent.activeTurnStartedAt:new Date(now).toISOString(),turn_id:turn,status:live?status:'offline'});}
    const fact=c.silence!,queued=queuedReportCount(c.notices),candidate=silenceCandidate({agentId:id,live,status,turnId:turn,startedAt:agent?.activeTurnStartedAt,observedSince:fact.since,lastActivity:fact.lastActivity,queued,minutes:this.sessionPrefs().values.busyMinutes,now});
    if(fact.banner&&!queued&&fact.banner.reason==='busy'){room.append({event:'controller_banner_cleared',episode:fact.banner.episode,reason:'回报队列已清空'});return;}
    if(fact.banner&&!candidate){room.append({event:'controller_banner_cleared',episode:fact.banner.episode,reason:'总控状态已恢复'});return;}
    if(candidate&&candidate.episode!==fact.clearedEpisode&&candidate.episode!==fact.banner?.episode)room.append({event:'controller_banner_shown',banner:candidate});
  }
  async restartController(room:Room,requestId:string,pendingCount:number,acknowledged:boolean,baseSeq:number){
    this.requireReady();const delivered=room.events.find(e=>e.event==='notice_delivered'&&e.request_id===requestId);if(delivered){if(!room.events.some(e=>e.event==='controller_restart_completed'&&e.request_id===requestId))room.append({event:'controller_restart_completed',request_id:requestId,sent:true});return {sent:true,duplicate:true};}const complete=room.events.find(e=>e.event==='controller_restart_completed'&&e.request_id===requestId);if(complete?.event==='controller_restart_completed')return {sent:complete.sent,duplicate:true};
    if(!room.events.some(e=>e.event==='controller_restart_requested'&&e.request_id===requestId))this.assertBase(room,baseSeq);
    const result=await this.deliver(room,{force:true,acknowledged,pendingCount,requestId,restart:true});return result;
  }
  async activity(agentId: string, action: string, at: string): Promise<void> {
    this.deliveryGate.reset(agentId);
    await this.providerWaiting(agentId,null,at);
    if (!this.adapter.isLive(agentId) || !Number.isFinite(Date.parse(at))) return;
    for(const room of this.store.rooms.values()){const c=room.state.controller;if(room.readOnlyReason||room.state.closed||c?.agentId!==agentId)continue;const f=c.silence;if(!f)continue;if(f.banner){room.append({event:'controller_banner_cleared',episode:f.banner.episode,reason:`总控有了新动静（${action}）`});room.append({event:'controller_activity_observed',agent_id:agentId,at});}else if(!f.lastActivity||Date.parse(at)-Date.parse(f.lastActivity)>10000)room.append({event:'controller_activity_observed',agent_id:agentId,at});}
    for (const room of this.store.rooms.values()) for (const line of room.state.controller?.lines ?? []) {
      const round = currentRound(line);
      if (!room.readOnlyReason && !room.state.closed && !line.done && round?.agentId === agentId && round.phase === 'running') {
        const wasQuiet = !!round.quietEpisode;
        this.withdrawQuiet(room,line,round);
        const key = room.id+'/'+line.id+'/'+round.n, time = Date.parse(at), window = this.activityWindows.get(key);
        if (!wasQuiet && window && time - window.flushed < 10000) { window.pending = {action,at}; continue; }
        room.append({ event: 'round_activity', line_id: line.id, round: round.n, action, observed_at: at });
        this.activityWindows.set(key, {room,line,round,flushed:time,pending:null});
      }
    }
  }
  /** 0.15: the controller opened a native sub-agent instead of dispatching; recorded under the stage it most likely belongs to, as a hint only. */
  subagentObserved(agentId: string, call: { callId: string; title: string }, _at: string): void {
    for (const room of this.store.rooms.values()) {
      const c = room.state.controller;
      if (room.readOnlyReason || room.state.closed || !c?.tasksRequired || c.agentId !== agentId) continue;
      const hit = latestActiveStage(c.tasks);
      if (!hit || room.events.some(e => e.event === 'task_subagent_unregistered' && e.call_id === call.callId)) continue;
      room.append({ event: 'task_subagent_unregistered', call_id: call.callId, title: call.title, stage_id: hit.stage.id });
    }
  }
  /** 0.15 live test: a controller "registered" a task in its own to-do tool and told the host 「请确认」 with nothing to confirm.
   *  While no task is waiting or in progress, using that tool earns one reminder per controller session (B01). */
  todoObserved(agentId: string, call: { callId: string; name: string }, _at: string): void {
    if (this.todoCalls.has(call.callId)) return;
    this.todoCalls.add(call.callId);
    for (const room of this.store.rooms.values()) {
      const c = room.state.controller;
      if (room.readOnlyReason || room.state.closed || !c?.tasksRequired || c.agentId !== agentId) continue;
      if ((c.tasks ?? []).some(t => t.status === 'proposed' || t.status === 'active')) continue;
      // B01: a deterministic id records "already reminded" in the ledger, so delivery or a plugin reload
      // cannot send it a second time; a new controller session gets its own id.
      const id = `todo-reminder-${agentId}`;
      if (c.notices.some(n => n.id === id)) continue;
      room.append({ event: 'notice_queued', notice_id: id, message_id: `dr-${room.id}-${id}`, line_id: null, round: null, kind: 'system', text: `${TODO_REMINDER}（${call.name}），任务台看不到，主持人那边没有待确认卡。要登记任务请用 task new（见房间说明「任务与阶段」）；自带待办只在任务开工后记阶段内细步骤。` });
    }
  }
  flushActivity(now = Date.now()): void {
    for (const [key,w] of this.activityWindows) {
      if (w.room.readOnlyReason || w.room.state.closed || w.line.done || currentRound(w.line) !== w.round || w.round.phase !== 'running') { this.activityWindows.delete(key); continue; }
      if (w.pending && now - w.flushed >= 10000) { w.room.append({event:'round_activity',line_id:w.line.id,round:w.round.n,action:w.pending.action,observed_at:w.pending.at}); w.flushed = now; w.pending = null; }
    }
  }
  async restore(agents?: Map<string, AgentBrief>): Promise<void> {
    await this.recovery.run('restore', async () => {
      this.recordsLoaded();
      if (!this.adapter.connected()) throw Error('插件恢复中：守护进程连接未就绪');
      this.phase = 'connection_ready';
      // O03: startup and every recovery start with one full notice scan; ticks after that scan only the tail.
      this.noticeScanSeq.clear();
      try {
        const snapshot = agents ?? await this.adapter.listAgents({fresh:true}), epoch = this.adapter.daemonEpoch();
        for (const room of this.store.rooms.values()) {
          const c = room.state.controller;
           if (!c || room.readOnlyReason) continue;
           // 0.14.3 r1 (RV03): same per-room isolation as the engine drive loop — a failed archive
           // pass reports the room and moves on instead of aborting the whole restore. r2: the
           // failed room itself also keeps restoring — the failure skips archival only.
           try { await this.sessionArchiver.run(room); } catch (error) { this.reportError(error, room.id); }
           // r3 (R2-05): same rule as the engine — a failed ledger write can make the room
           // read-only mid-restore; stop before any further side effect for it.
           if(room.readOnlyReason)continue;
           if(room.state.closed)continue;
          try {
          this.prepareCreation(room);await this.queueFirstMessage(room);
           this.syncRules(room);
          this.reconcilePermissions(room,snapshot);
          this.repairNotices(room);
          if (!c.agentId && c.plan && !c.setupError) await this.ensureController(room, true);
          if (c.agentId && snapshot.get(c.agentId)?.archivedAt) this.onArchived(c.agentId);
          for (const pending of c.pending.filter(p => p.decision === true)) {
            const decision = room.events.find(e => e.event === 'dispatch_decided' && e.pending_id === pending.id);
            const key = decision?.request_id ?? `approved-${pending.id}`;
            if (room.events.some(e => e.event === 'round_planned' && e.command_id === key || e.event === 'dispatch_rejected' && e.command_id === key && !room.events.some(x => x.event === 'line_created' && x.command_id === key))) continue;
            try { await this.dispatchInternal(room, pending.input, pending.config, key, true,pending.id); }
            catch (error) { if (room.events.some(e => e.event === 'line_created' && e.command_id === key) || /connection|timeout|disk|disconnected|outcome_unknown/i.test(String(error))) throw error; }
          }
          for (const line of c.lines) {
            const round = currentRound(line);
            if (line.done || !round || round.aborted) continue;
            try {
            if (line.finish) { await this.finishLine(room, line); continue; }
            if (!round.startedAt || !round.sent) { this.kickRound(room, line, round); continue; }
            if (!['running', 'permission', 'checking'].includes(round.phase)) continue;
            const live = round.agentId ? snapshot.get(round.agentId) : undefined;
            const sameBoot = !!epoch && round.epoch === epoch;
            if (sameBoot && round.agentId && this.adapter.isLive(round.agentId) && live?.status === 'running') {
              room.append({ event: 'round_observation', line_id: line.id, round: round.n, observed: true, elapsed_ms: roundElapsed(round) });
              continue;
            }
            if (sameBoot && !this.adapter.isLive(round.agentId!) && live && (live.rawStatus ?? live.status) === 'running') {
              // A plugin reload stops observation, not the provider task (G18).
              if (round.observationActive) room.append({ event: 'round_observation', line_id: line.id, round: round.n, observed: false, elapsed_ms: roundElapsed(round, Date.parse(round.actionAt)) });
              continue;
            }
            const file = readControllerResult(line.workdir, round.role, round.startedAt);
            if (file.exists && file.fresh && !file.error) await this.checkRound(room, line, round, sameBoot && this.adapter.isLive(round.agentId!) && live?.status === 'idle' ? 'idle' : 'unverified');
            else if (live && (live.rawStatus ?? live.status) === 'idle') {
              await this.checkRound(room, line, round, sameBoot && this.adapter.isLive(round.agentId!) ? 'idle' : 'unverified');
              room.append({event:'round_progress',line_id:line.id,round:round.n,phase:'queued',action:'已结束但没有结果文件'});
            } else if (sameBoot && this.adapter.isLive(round.agentId!) && live?.status === 'error') await this.checkRound(room,line,round,'error');
            else {
              room.append({ event: 'round_interrupted', line_id: line.id, round: round.n, action: round.action, elapsed_ms: roundElapsed(round, Date.parse(round.actionAt)) });
              this.notifyRound(room, line, round, 'interrupted');
            }
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              if (!round.aborted) room.append({event:'round_progress',line_id:line.id,round:round.n,phase:'error',action:'恢复失败，待处理：'+reason});
              this.reportError(`${line.id} 第 ${round.n} 轮恢复失败：${hostErrorText(reason)}`, room.id, {line:line.id,round:round.n});
            }
          }
          } catch (error) { this.reportError(error, room.id); }
        }
        this.phase = 'recovered'; this.observationError = null;
      } catch (error) { this.phase = 'connection_ready'; this.observationError = error instanceof Error ? error.message : String(error); throw error; }
    });
  }
  async checkRound(room: Room, line: ControllerLine, round: ControllerRound, status: 'idle' | 'error' | 'permission' | 'unverified'): Promise<void> {
    room.assertWritable();
    if (status === 'permission') { this.attention(room, line, round, 'permission', 'permission'); return; }
    await this.checking.run(`${room.id}/${line.id}/${round.n}`, async () => {
      if (round.checks) return;
      const resume=round.resume,phase=round.phase;
      const current=()=>!room.state.closed&&!line.done&&currentRound(line)===round&&round.resume===resume&&round.phase===phase&&!round.checks;
      if(status==='idle'&&round.agentId){const agent=(await this.adapter.listAgents({fresh:true})).get(round.agentId);if(agent?.activeTurnId||agent?.status==='running'||!round.sent)return;}
      let lastReply: string | null = null;
      if (status !== 'unverified' && round.agentId && this.adapter.isLive(round.agentId)) {
        try { const reply = await this.adapter.readReply(round.agentId, round.resume?.messageId ?? round.messageId); lastReply = reply.found && reply.userMessageFound ? reply.finalText ?? null : null; }
        catch (error) { this.reportError(`结果回复未取得：${error instanceof Error ? error.message : String(error)}`, room.id); }
      }
      if(!current())return;
      if (status === 'idle' && !round.idleSince) room.append({ event: 'round_turn_ended', line_id: line.id, round: round.n, turn_id: null, elapsed_ms: roundElapsed(round) });
      if(status==='idle'&&round.agentId){const agent=(await this.adapter.listAgents({fresh:true})).get(round.agentId);if(agent?.activeTurnId||agent?.status==='running'||!round.sent)return;}
      const gitEnded=await collectGitFacts(line.workdir,this.clock());if(!current())return;
      room.append({event:'round_git_checked',line_id:line.id,round:round.n,facts:gitEnded});
      const resumedAt=room.events.findLast(e=>e.event==='round_resumed'&&e.line_id===line.id&&e.round===round.n)?.ts;
      const facts = await checkControllerResult({ reportChars:round.reportChars,lineId:line.id,gitPlanned:round.gitPlanned,gitEnded, workdir: line.workdir, mainDir: room.state.projectDir, role: round.role, startedAt: resumedAt ?? round.startedAt ?? round.plannedAt, turnStatus: status, mainDigest: round.mainDigest, lastReply });
      // Result reads await the host and Git; a stop/resume or a newer round may have landed meanwhile.
      if(!current())return;
      const injectionRules=scanReport(facts.report,JSON.parse(fs.readFileSync(path.join(this.catalog.pluginDir,'data/report-injection.json'),'utf8')) as InjectionRule[]);
      if(injectionRules.length)room.append({event:'report_injection_detected',line_id:line.id,round:round.n,rule_ids:injectionRules});
      room.append({ event: 'round_checked', line_id: line.id, round: round.n, checks: facts.checks, verdict: facts.verdict, result_path: facts.resultPath, report: facts.report, elapsed_ms: roundElapsed(round) });
      if (status === 'error') room.append({ event: 'round_progress', line_id: line.id, round: round.n, phase: status, action: '回合出错' });
      this.notifyRound(room, line, round);
    });
  }
  attention(room: Room, line: ControllerLine, round: ControllerRound, status: 'permission' | 'error', key: string): void {
    const c = this.state(room), id = `${line.id}-r${round.n}-${status}-${sha256(key).slice(0, 12)}`;
    if (round.phase !== status) room.append({ event: 'round_progress', line_id: line.id, round: round.n, phase: status, action: status === 'permission' ? '等待原生批准' : '回合出错' });
    if(status==='error'&&c.notices.some(n=>n.lineId===line.id&&n.round===round.n&&n.kind==='result'&&n.status==='queued'))return;
    if (!c.notices.some(n => n.id === id)) room.append({ event: 'notice_queued', notice_id: id, message_id: `dr-${room.id}-${id}`, line_id: line.id, round: round.n, kind: 'system', text: `${line.id} ${line.title} · 第 ${round.n} 轮${status === 'permission' ? '等待原生批准，请在原生会话里处理' : '回合出错，请核对原生会话'}。插件不代答权限请求，结果尚待机械核对。` });
  }
  async onTurnEnded(agentId: string, turnId: string | null): Promise<void> {
    if (!this.adapter.isLive(agentId)) return;
    for (const room of this.store.rooms.values()) for (const line of room.state.controller?.lines ?? []) {
      const round = currentRound(line);
      if (!room.readOnlyReason && !room.state.closed && !line.done && round?.agentId === agentId && !['canceled', 'stopped', 'interrupted'].includes(round.phase)) {
        if (!round.idleSince) room.append({ event: 'round_turn_ended', line_id: line.id, round: round.n, turn_id: turnId, elapsed_ms: roundElapsed(round) });
        const agent = (await this.adapter.listAgents({fresh:true})).get(agentId);
        await this.checkRound(room, line, round, agent?.pendingPermissions.length ? 'permission' : agent?.status === 'error' ? 'error' : 'idle');
      }
    }
    if (turnId) await this.captureControllerTurn(agentId, turnId);
  }
  async resume(room: Room, id: string, commandId?: string): Promise<LineResult> {
    this.requireReady();
    let chosen: { line: ControllerLine; round: ControllerRound } | null = null;
    await this.stopping.run(`${room.id}:${controllerLine(this.state(room),id)?.id??id}`,()=>this.planner.run('plans', async () => {
      const line = controllerLine(this.state(room), id), round = line && currentRound(line);
      this.assertRecoverable(room,line,round);
      if (!line || !round?.agentId || !round.startedAt || round.aborted) throw Error('本轮没有可续接的原会话，请用 restart 重新开始');
      const stopped=round.phase==='stopped',agent=(await this.adapter.listAgents({fresh:true})).get(round.agentId);
      this.assertRecoverable(room,line,round);
      if(stopped&&(!agent||agent.archivedAt))throw Error('原会话不存在或已归档，请用 restart 重新开始');
      if(stopped&&(agent?.status==='running'||agent?.activeTurnId||agent?.pendingPermissions.length))throw Error('原会话仍在运行或等待批准，请先停止');
      this.validateLocation(room,line.workdir,line.id,true);
      if(round.taskStage){const hit=findStage(this.state(room).tasks,round.taskStage);if(!hit||hit.task.status!=='active')throw Error('本轮关联任务已经结束，不能续接');}
      const reason=stopped?'你上次的任务已停止，现在继续原任务。':`你上次${round.action}时被守护进程重启打断了。`;
      const text = `${reason}先检查工作目录现状（git status、上次的输出），再继续完成原任务单；更新结果文件后结束本轮。\n原任务单：${round.brief}\n工作目录：${line.workdir}\n${WORK_SCOPE_NOTE}${round.reportChars===undefined?'':`\n结果文件的「## 回报」一节与最终回复各不超过 ${round.reportChars} 字。`}`;
      room.append({ event: 'round_resumed', line_id: line.id, round: round.n, message_id: `dr-resume-${randomUUID()}`, text, epoch: this.adapter.daemonEpoch(), ...(commandId ? { command_id: commandId } : {}) });
      chosen = { line, round };
    }));
    const { line, round } = chosen! as { line: ControllerLine; round: ControllerRound };
    this.kickRound(room, line, round); return { ok: true, line: line.id, agentId: round.agentId, status: 'dispatching',receipt:round.receipt??null };
  }
  async restart(room: Room, id: string, commandId?: string,tier?:string,model?:string,taskStage?:string,overrides:Pick<DispatchInput,'model'|'thinking'|'fast'>={}): Promise<LineResult> {
    this.requireReady();
    const line = controllerLine(this.state(room), id), round = line && currentRound(line);
    this.assertRecoverable(room,line,round);
    return this.dispatch(room, { title: line!.title, tier: tier||round!.requestedTier,model:model||undefined,role:round!.role, brief: round!.brief, workdir: line!.workdir, line: line!.id, newSession: true,...overrides,...(taskStage?{taskStage}:{}) }, undefined, commandId);
  }
  private assertRecoverable(room:Room,line:ControllerLine|undefined,round:ControllerRound|undefined):void{
    this.requireReady();room.assertWritable();const c=this.state(room);
    if(room.state.closed||c.closeIntent)throw Error('房间已结束或正在结束');
    if(c.paused)throw Error('房间已暂停');
    if(!line||line.done||line.finish||!round||currentRound(line)!==round)throw Error('任务线不存在、已变化或已收尾');
    if(round.processes.length||round.processError)throw Error('请先处理残留进程或明确确认无残留');
    if(!['interrupted','stopped'].includes(round.phase))throw Error('这条线没有可恢复的被打断或已停止轮次');
  }
  private boundElsewhere(agentId: string, roomId?: string): boolean {
    return [...this.store.rooms.values()].some(r => r.id !== roomId && !r.state.closed && r.state.controller?.agentId === agentId);
  }
  async checkConfig(provider: string, config: SessionConfig, role: 'controller'|'task' = 'task',policy?:ProviderPolicyTable): Promise<{ unchecked: boolean; thinking: string | null;displayName:string|null }> {
    const checked = await this.checkStoredConfig(provider, config, role,policy);
    await this.adapter.assertProvider(provider);
    return checked;
  }
  /** A future worker's saved configuration does not require that provider to be enabled now. */
  private async checkStoredConfig(provider: string, config: SessionConfig, role: 'controller'|'task' = 'task',policy?:ProviderPolicyTable): Promise<{ unchecked: boolean; thinking: string | null;displayName:string|null }> {
    if(blockedGrokModel(config.model))throw Error('Grok：余额已停用');
    await this.assertRole(provider,role,policy);
    let list;
    try { list = shapeModelList(await this.adapter.listModels(provider)); }
    catch (error) { list = shapeModelList(null, error instanceof Error ? error.message : String(error)); }
    if(blockedGrokModel(config.model??list.defaultModel))throw Error('Grok：余额已停用');
    if(role==='task')await this.assertTaskModel(provider,config.model??list.defaultModel,undefined,policy);
    if(policy&&(list.error||!list.models.length))throw Error(list.error??`${provider} 的模型清单为空，无法校验档位`);
    const result = checkSessionConfig(list, provider, config);
    if (!result.ok) throw Error(result.reason);
    return {...result,displayName:list.models.find(m=>m.id===(config.model??list.defaultModel))?.name??null};
  }
  async validateSettings(values:unknown):Promise<void>{
    this.invalidateViewSettings();
    const parsed=controllerSettings.schema.safeParse(values);
    if(!parsed.success)throw Error(parsed.error.issues.map(i=>i.message).join('；'));
    for(const tier of parsed.data.tiers??[])await this.checkConfig(tier.provider,tier,'task',parsed.data.providers);
  }
  async create(spec: ControllerCreateSpec): Promise<Room> {
    this.requireReady();
    return this.planner.run('plans', () => this.createInside(spec));
  }
  async taskTiers(cached=false):Promise<TierRule[]> {
    const saved=await this.tierSettings(!cached);if(saved!==undefined)return structuredClone(saved);
    const policy=await this.providerPolicy(!cached),providers=await this.adapter.providerOptions({fresh:!cached}),tiers:TierRule[]=[];
    for(const provider of providers){
      if(!providerChoice(provider.id,'task',policy).enabled)continue;
      try{if(cached&&'unavailableReason' in provider){if(provider.unavailableReason)continue;}else await this.adapter.assertProvider(provider.id);}catch{continue;}
      const list=shapeModelList(await this.adapter.listModels(provider.id));
      if(list.error)throw Error(list.error);
      const models=list.models.filter(m=>taskModelChoice(provider.id,m.id,policy).enabled);
      const preferred=[...models].sort((a,b)=>Number(b.id===list.defaultModel)-Number(a.id===list.defaultModel)).slice(0,2);
      for(const [i,m] of preferred.entries())tiers.push({name:`${provider.id} · ${m.name}`,purpose:i?'验收与文案':'常规实施与小改',provider:provider.id,model:m.id,thinking:m.defaultThinking,mode:provider.modes.find(m=>!m.planning)?.id??null,fast:false,terminal:providerTransport(provider.id).transport==='non-acp',approval:false,independent:i===1});
    }
    return tiers;
  }
  async effectiveRules(room:Room):Promise<ControllerRules>{const tiers=await this.taskTiers();return {...this.state(room).rules,tiers};}
  // 0.18.1: the panel polls the view every ~2 s; regenerating first-use suggestions there queried
  // every provider (list/modes/models) per poll and flooded the daemon after a restart. The view
  // shares one in-flight build and reuses it for a minute; dispatch, review and saves stay fresh.
  private viewTiers:{at:number;promise:Promise<TierRule[]>}|null=null;
  invalidateViewSettings():void{this.viewTiers=null;}
  async cachedTaskTiers():Promise<TierRule[]>{
   const saved=await this.tierSettings();if(saved!==undefined){this.viewTiers=null;return structuredClone(saved);}
   const now=this.clock();
   if(!this.viewTiers||now-this.viewTiers.at>=60_000){const promise=this.taskTiers(true);this.viewTiers={at:now,promise};promise.catch(()=>{if(this.viewTiers?.promise===promise)this.viewTiers=null;});}
   return structuredClone(await this.viewTiers.promise);
  }
  async viewRules(room:Room):Promise<ControllerRules>{return {...this.state(room).rules,tiers:await this.cachedTaskTiers()};}
  async initialRules(cached=false): Promise<ControllerRules> {
    const rules=newControllerRules(),tiers=cached?await this.cachedTaskTiers():await this.taskTiers();
    return {...rules,tiers,defaultReviewTier:(tiers.find(t=>t.independent)??tiers[0])?.name};
  }
  private creation(room:Room){const first=room.events[0];return first?.event==='room_created'?first.controller_creation:undefined;}
  private prepareCreation(room:Room):void{
    const creation=this.creation(room);if(!creation)return;
    if(!room.events.some(e=>e.event==='rules_changed'))room.append({event:'rules_changed',rules:creation.rules,changes:['初始规则表']});
    if(!this.state(room).plan)room.append({event:'controller_planned',plan:creation.plan});
    if(creation.plan.source==='new'&&!this.state(room).sessionName){const prefs=this.sessionPrefs(),date=shanghaiDate(this.clock()),title=renderSessionName(prefs.values.controllerName,{房间:room.state.shortName,线号:'',标题:'',角色:'总控',谁:'',轮:'',日期:date});room.append({event:'controller_session_name_planned',title,prefs_version:prefs.prefsVersion,date});}
  }
  private async queueFirstMessage(room:Room):Promise<void>{
    // Older clients and persisted requests may carry an explicit message. Empty or omitted input
    // creates only the controller; never synthesize a greeting, including during recovery.
    const firstMessage=this.creation(room)?.firstMessage?.trim();if(!firstMessage)return;
    const requestId='bootstrap-'+room.id;
    if(!room.events.some(e=>e.event==='notice_queued'&&e.request_id===requestId))this.queueHost(room,(this.state(room).plan?.systemPrompt?(await this.introduction(room))+'\n\n':'')+firstMessage,requestId);
  }
  private async mainWorkspace(room:Room):Promise<void>{
    const plan=this.state(room).plan;if(!plan||plan.workspaceId)return;
    if(!plan.workspaceIntent)throw Error('缺少主工作区创建凭据');
    const intent=plan.workspaceIntent;
    const matches=(await this.adapter.listWorkspaces()).filter(w=>w.title===intent.title&&w.cwd&&canonicalDirectory(w.cwd)===canonicalDirectory(intent.path));
    if(matches.length>1)throw Error('主工作区创建结果不明：同一创建凭据对应多个工作区');
    const id=matches[0]?.id??await this.adapter.createWorkspace(intent.path,intent.title);
    room.append({event:'controller_workspace_ready',workspace_id:id});
  }
  private async assertTakeover(agentId:string,switchBypass=false):Promise<void>{
    const actual=await this.adapter.agentMetadata(agentId);
    if(!actual||actual.archivedAt)throw Error('总控会话不存在或已归档');
    if(!['claude','codex','devin'].includes(actual.provider))throw Error('这家尚未实测能当总控；仅 Claude、Codex、Devin 可接管');
    const mode=controllerBypass(actual.provider);
    if(actual.mode!==mode){
      if(!switchBypass)throw Error('会话必须使用 bypass；请明确同意切换后再接管');
      if(actual.status==='running'||actual.pendingPermissions.length)throw Error('请等当前回合结束后再切换 bypass');
      await this.adapter.applyConfig(agentId,{model:actual.model,thinking:actual.thinking,mode});
      const confirmed=await this.adapter.agentMetadata(agentId);if(confirmed?.mode!==mode)throw Error('bypass 切换未核实，未创建房间');
    }
  }
  private async createInside(spec: ControllerCreateSpec): Promise<Room> {
    this.requireReady();
    const fingerprint=sha256(JSON.stringify({shortName:spec.shortName,projectDir:path.resolve(spec.projectDir),workspaceId:spec.workspaceId??null,recordDir:spec.recordDir??null,controller:spec.controller,rules:spec.rules??null,firstMessage:spec.firstMessage??null,...(spec.tasks===false?{tasks:false}:{})}));
    if(spec.requestId){
      const existing=[...this.store.rooms.values()].find(r=>r.events.some(e=>e.event==='room_created'&&e.request_id===spec.requestId));
      if(existing){if((this.creation(existing)?.fingerprint??existing.state.controller?.plan?.fingerprint)!==fingerprint)throw Error('请求编号已用于不同的建房参数');this.prepareCreation(existing);await this.ensureController(existing);await this.queueFirstMessage(existing);this.syncRules(existing);return existing;}
    }
    if(spec.workspaceId!==undefined&&!spec.workspaceId)throw Error('请选择主工作区');
    if(!/^[\p{L}\p{N}-]{1,24}$/u.test(spec.shortName))throw Error('房间名只允许中英文、数字、短横线，最长 24 字符');
    const projectDir=path.resolve(spec.projectDir);
    if(!fs.existsSync(projectDir)||!fs.statSync(projectDir).isDirectory())throw Error('主工作区目录不存在');
    if(spec.workspaceId){const cwd=await this.adapter.workspaceDirectory(spec.workspaceId);if(!cwd||canonicalDirectory(cwd)!==canonicalDirectory(projectDir))throw Error('主工作区与项目目录不一致');}
    const source=spec.controller;let check:{unchecked:boolean;thinking:string|null}|null=null,controllerModel:string|null=null;
    if(source.source==='existing'){
      if(this.boundElsewhere(source.agentId))throw Error('这个会话已经是别的房间的总控');
      const agent=(await this.adapter.listAgents({fresh:true})).get(source.agentId);
      if(!agent||agent.archivedAt)throw Error('总控会话不存在或已归档，请换一个总控');await this.assertRole(agent.provider,'controller');
      if(!spec.workspaceId)throw Error('接管会话必须选择主工作区');
      const metadata=await this.adapter.agentMetadata(source.agentId);
      if(!metadata||metadata.workspaceId!==spec.workspaceId||canonicalDirectory(metadata.cwd??'')!==canonicalDirectory(projectDir))throw Error('接管会话与主工作区不一致');
      await this.requireControllerModel(metadata.provider,metadata.model);
      await this.assertTakeover(source.agentId,source.switchBypass===true);
    }else{controllerModel=await this.requireControllerModel(source.provider,source.model,true);check=await this.checkConfig(source.provider,{...source,model:controllerModel},'controller');}
    const defaults=await this.initialRules(),rules=spec.rules?await this.validateRules({...spec.rules,tiers:defaults.tiers}):defaults,id=randomUUID();
    const dir=path.resolve(spec.recordDir||recordDirFor(this.catalog.defaults.recordDirTemplate,projectDir,spec.shortName,new Date(),dataHome(),this.catalog.defaults.timezone));
    if(fs.existsSync(path.join(dir,'room.jsonl')))throw Error('记录目录已被其他房间使用');
    const knownTitles=new Set((await this.adapter.listWorkspaces()).filter(w=>w.cwd&&canonicalDirectory(w.cwd)===canonicalDirectory(projectDir)).map(w=>w.title));
    let workspaceTitle=spec.shortName+' · 总控',suffix=2;while(knownTitles.has(workspaceTitle))workspaceTitle=spec.shortName+' · 总控 '+suffix++;
    const plan={fingerprint,source:source.source,agentId:source.source==='existing'?source.agentId:null,provider:source.source==='new'?source.provider:null,config:source.source==='new'?{model:controllerModel,thinking:check!.thinking,mode:source.mode}:null,workspaceId:spec.workspaceId??'',createKey:'controller-'+id,systemPrompt:source.source==='new'&&['claude','codex'].includes(source.provider),...(!spec.workspaceId?{workspaceIntent:{path:projectDir,title:workspaceTitle}}:{})};
    const room=this.store.create(dir,finalizeEvent({event:'room_created',kind:'controller',template:'room',protocol:'controller-2',template_version:1,prompt_version:1,short_name:spec.shortName,project_dir:projectDir,record_dir:dir,participants:[],settings:{guards:guardSettings(this.catalog.defaults),rebuild_max_chars:this.catalog.defaults.rebuildMaxChars,required_sheet_sections:[]},plugin_version:PLUGIN_VERSION,request_id:spec.requestId??null,controller_creation:{fingerprint,rules,plan,...(spec.firstMessage!==undefined?{firstMessage:spec.firstMessage}:{})}},id,1,new Date().toISOString()));
    room.append({event:'room_timezone_set',timezone:this.catalog.defaults.timezone});
    if(spec.tasks!==false)room.append({event:'tasks_enabled'});
    this.prepareCreation(room);await this.ensureController(room);await this.queueFirstMessage(room);this.syncRules(room);return room;
  }
  private async ensureController(room: Room, recovering = false): Promise<void> {
    room.assertWritable();
    this.prepareCreation(room);
    const plan = this.state(room).plan; if (!plan || this.state(room).agentId) return;
    await this.mainWorkspace(room);
    if (this.state(room).setupError) throw Error(this.state(room).setupError!);
    if (plan.source === 'new' && !plan.agentId) {
      const introduction=plan.systemPrompt?await this.introduction(room):null;
      const input = () => ({ provider: plan.provider!, ...plan.config!, cwd: room.state.projectDir, title: this.state(room).sessionName?.title??`${room.state.shortName} · 总控`, env: {}, idempotencyKey: plan.createKey, workspaceId: plan.workspaceId, labels: { 'discussion-room.room': room.id, 'discussion-room.role': 'controller' }, ...(plan.systemPrompt ? { systemPrompt: introduction! } : {}) });
      let id: string;
      try { id = await this.adapter.createAgent(input()); }
      catch (error) {
        if (classifySendError(error instanceof Error ? error.message : String(error)) !== 'outcome_unknown') throw error;
        const matches = [...(await this.adapter.listAgents({fresh:true})).values()].filter(a => !a.archivedAt && a.labels?.['discussion-room.room'] === room.id && a.labels?.['discussion-room.role'] === 'controller');
        if (matches.length > 1) throw Error('总控创建未确认，找到多个同标签会话，请换一个总控');
        room.append({ event: 'controller_creation_recovered', create_key: matches.length ? plan.createKey : `controller-${randomUUID()}`, agent_id: matches[0]?.id ?? null, reason: matches.length ? '接管同标签的半建会话' : '原创建键结果不明，记录新键重建' });
        id = matches[0]?.id ?? await this.adapter.createAgent(input());
      }
      room.append({ event: 'controller_creation_recovered', create_key: plan.createKey, agent_id: id, reason: '记录已建立的总控会话' });
    }
    if (plan.source === 'new') {
      const actual = await this.adapter.agentMetadata(plan.agentId!);
      try {
        if (!actual || actual.archivedAt || !actual.cwd || canonicalDirectory(actual.cwd) !== canonicalDirectory(room.state.projectDir) || actual.workspaceId !== plan.workspaceId || actual.provider !== plan.provider || actual.labels?.['discussion-room.room'] !== room.id || actual.labels?.['discussion-room.role'] !== 'controller') throw Error('实际总控会话的目录、提供方或标签不一致，请换一个总控');
        for (const key of ['model', 'thinking', 'mode'] as const) if (plan.config![key] !== null && actual[key] !== plan.config![key]) throw Error(`实际总控 ${key} 与请求不一致，请换一个总控`);
      } catch (error) { room.append({ event: 'controller_setup_aborted', reason: error instanceof Error ? error.message : String(error) }); throw error; }
    }
    await this.bindInside(room, plan.agentId!, plan.workspaceId, plan.systemPrompt, plan.source, recovering);
  }
  async bind(room: Room, agentId: string, workspaceId: string, systemPrompt: boolean, source: 'new' | 'existing' = 'existing', requestId?: string): Promise<void> {
    this.requireReady();
    return this.planner.run('plans', async () => {
      const actual=await this.adapter.agentMetadata(agentId);if(!actual||actual.archivedAt)throw Error('主持人对话不存在或已归档');
      await this.requireControllerModel(actual.provider,actual.model);
      await this.bindInside(room, agentId, workspaceId, systemPrompt, source, false, requestId);
    });
  }
  private async bindInside(room: Room, agentId: string, workspaceId: string, systemPrompt: boolean, source: 'new' | 'existing', recovering = false, requestId?: string): Promise<void> {
    room.assertWritable();
    if (this.delivering.has(room.id)) throw Error('通知正在送达，不能换总控');
    if(this.state(room).notices.some(n=>n.status==='unknown'||n.sending))throw Error('先处理送达不明，再换总控；原通知目标不能更改');
    this.binding.add(room.id);
    try {
    if (!recovering) this.requireReady();
    if (this.boundElsewhere(agentId, room.id)) throw Error('这个会话已经是别的房间的总控');
    const agent = (await this.adapter.listAgents({fresh:true})).get(agentId);
    if (!agent || agent.archivedAt) throw Error('总控会话不存在或已归档');
    await this.assertRole(agent.provider,'controller');
    if(source==='existing'&&this.creation(room)?.plan.source==='existing')await this.assertTakeover(agentId);
    const previous=this.state(room).agentId;
    room.append({ event: 'controller_bound', agent_id: agentId, provider: agent.provider, workspace_id: workspaceId, source, system_prompt: systemPrompt, request_id: requestId ?? null });
    if(previous&&previous!==agentId)room.append({event:'controller_rebound',previous_agent_id:previous,agent_id:agentId,request_id:requestId??null});
    // Instructions remain pending until actual content is sent through the task desk.
    } finally {this.binding.delete(room.id);}
  }
  who(dir:string){
    this.requireReady();if(this.store.loadErrors.length)throw Error('记录未完整核对，不能判定目录无人负责');
    let realPath:string;try{realPath=fs.realpathSync.native(path.resolve(dir));if(!fs.statSync(realPath).isDirectory())throw Error('不是目录');}catch(error){throw Error('目录未核对：'+String(error));}
    const query=canonicalDirectory(realPath),overlaps:{roomId:string;shortName:string;kind:'line'|'pending';id:string;title:string;status:string;controllerId:string|null;realPath:string}[]=[];
    for(const room of this.store.rooms.values()){
      if(room.state.closed)continue;if(room.readOnlyReason)throw Error('记录未核对：'+room.readOnlyReason);const c=room.state.controller;if(!c)continue;
      const candidates=[...c.lines.filter(l=>!l.done).map(l=>({kind:'line' as const,id:l.id,title:l.title,dir:l.workdir,status:currentRound(l)?.phase??'dispatching'})),...c.pending.filter(p=>p.decision===null).map(p=>({kind:'pending' as const,id:p.id,title:p.input.title,dir:p.input.workdir,status:'pending'}))];
      for(const item of candidates){let actual:string;try{actual=realpathOrVanished(item.dir);}catch(error){throw Error('任务目录未核对：'+String(error));}const key=canonicalDirectory(actual);if(containsDirectory(query,key)||containsDirectory(key,query))overlaps.push({roomId:room.id,shortName:room.state.shortName,kind:item.kind,id:item.id,title:item.title,status:item.status,controllerId:c.agentId,realPath:actual});}
    }
    return {ok:true as const,queriedAt:new Date(this.clock()).toISOString(),realPath,overlaps};
  }
  commandResult(roomId: string, commandId: string): ControllerCommandResult {
    return this.commandReply(this.store.get(roomId), this.storedCommandResult(roomId, commandId));
  }
  // 0.15.6: reminders reflect the reply-time state, never the durable command receipt.
  private commandReply(room: Room | null, result: ControllerCommandResult): ControllerCommandResult {
    const {todo: _todo, ...reply}=result,c=room?.state.controller;
    if(!room||!c?.tasksRequired||room.state.closed||!reply.ok&&(room.readOnlyReason||!this.health().ready))return reply;
    const mentioned=/这个任务还有任务线没收尾：([^。]*)/.exec(reply.note??'')?.[1]??'';
    const lines=c.lines.filter(l=>!l.done&&!mentioned.includes(`${l.id}（`)),items:string[]=[];
    for(const l of lines.filter(l=>linePhase(l)==='delivered')){
      const stage=currentRound(l)?.taskStage??l.taskStage,task=findTask(c.tasks,taskIdOfStage(stage??'')??'');
      items.push(`${l.id} 已交付${stage?`（${stage}）`:''}：核对通过就 done ${l.id}，不通过就${task?.status==='done'||task?.status==='dropped'?'向主持人说明':` rework ${l.id}`}`);
    }
    for(const l of lines.filter(l=>['error','interrupted','stopped','canceled'].includes(linePhase(l))))items.push(`${l.id} ${LINE_VIEW_LABEL[linePhase(l)]}：${currentRound(l)?.aborted?'本轮已中止，核对并清理残留后':`不再需要就 abandon ${l.id}，无残留再`} done ${l.id}`);
    for(const t of c.tasks??[])if(t.status==='active'&&isLastStage(t)&&c.lines.filter(l=>l.rounds.some(r=>taskIdOfStage(r.taskStage??'')===t.id)).every(l=>l.done))items.push(`${t.id} 已在最后阶段 ${t.current}，线都收尾了：做完了就 task done ${t.id}`);
    return items.length?{...reply,todo:'还没收尾：'+items.slice(0,3).join('；')+(items.length>3?`；另有 ${items.length-3} 项，用 status 看。`:'')}:reply;
  }
  private storedCommandResult(roomId: string, commandId: string): ControllerCommandResult {
    const room = this.store.get(roomId);
    const complete = room?.events.find(e => e.event === 'command_completed' && e.command_id === commandId);
    if (complete?.event === 'command_completed') return { ...complete.result, commandId, duplicate: true };
    const accepted = room?.events.find(e => e.event === 'command_accepted' && e.command_id === commandId);
    const plan = room?.events.find(e => e.event === 'round_planned' && e.command_id === commandId);
    const line = plan?.event === 'round_planned' && room ? controllerLine(this.state(room), plan.line_id) : null;
    return { ok: false, line: line?.id ?? null, agentId: line ? currentRound(line)?.agentId ?? null : null, commandId, status: accepted ? 'unconfirmed' : 'not_found', error: accepted ? '结果未确认，请用原命令编号查询或重试' : '命令编号不存在' };
  }
  async command(input: ControllerCommandInput): Promise<ControllerCommandResult> {
    const result=await this.commandRaw(input),room=this.store.get(input.roomId);
    if(input.callerId&&input.callerId!==room?.state.controller?.agentId)return result;
    return this.commandReply(room,result);
  }
  private async commandRaw(input: ControllerCommandInput): Promise<ControllerCommandResult> {
    const room = this.store.get(input.roomId), failed = (error: string): ControllerCommandResult => ({ ok: false, line: input.line, agentId: null, status: 'rejected', error, commandId: input.requestId });
    if (!room?.state.controller) return failed('总控房间不存在');
    if (input.callerId && input.callerId !== this.state(room).agentId) return failed('调用方不是这个房间的总控');
    if (input.queryId) return this.commandResult(room.id, input.queryId);
    if (input.command === 'status') return {...this.status(room,input.line),commandId:input.requestId};
    // 0.15: task ls / show only read, like status; they leave no command record behind.
    if (input.command === 'task' && ['ls', 'show'].includes(String(input.options['task-action'] ?? ''))) {
      try { return { ...await this.taskCommand(room, String(input.options['task-action']), { task: String(input.options.task ?? ''), title: '', steps: '', note: '', reason: '', after: '', skipRest: false }, input.requestId), commandId: input.requestId }; }
      catch (error) { return failed(error instanceof Error ? error.message : String(error)); }
    }
    if (room.readOnlyReason) return failed(`房间只读：${room.readOnlyReason}`);
    if (room.state.closed) return input.command === 'status' ? { ...this.status(room, input.line), commandId: input.requestId } : failed('房间已结束');
    if (!this.health().ready) return failed('插件恢复中，请稍后重试');
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.requestId)) return failed('命令编号格式不正确');
    // Options are sorted so retries with the same values have the same durable identity.
    const fingerprint = sha256(JSON.stringify({ room: room.id, command: input.command, line: input.line, options: Object.fromEntries(Object.entries(input.options).filter(([k]) => !['room', 'home', 'command-id'].includes(k)).sort(([a], [b]) => a.localeCompare(b))) }));
    const accepted = [...this.store.rooms.values()].flatMap(r => r.events).find(e => e.event === 'command_accepted' && e.command_id === input.requestId);
    if (accepted?.event === 'command_accepted' && accepted.fingerprint !== fingerprint) return failed('命令编号已用于不同的请求');
    const result = this.storedCommandResult(room.id, input.requestId);
    if (result.status !== 'not_found' && result.status !== 'unconfirmed') return input.command === 'task' ? this.currentTaskResult(room, result) : result;
    const running = this.commands.get(input.requestId);
    if (running) return { ...await running, duplicate: true };
    if (!accepted) room.append({ event: 'command_accepted', command_id: input.requestId, fingerprint, input, caller_checked: !!input.callerId });
    const promise = this.runCommand(room, input);
    this.commands.set(input.requestId, promise);
    try { return await promise; } finally { this.commands.delete(input.requestId); }
  }
  private async runCommand(room: Room, input: ControllerCommandInput): Promise<ControllerCommandResult> {
    if(this.state(room).paused&&['dispatch','rework','review','resume','restart'].includes(input.command))return {ok:false,line:input.line,agentId:null,status:'rejected',error:'房间已暂停',commandId:input.requestId};
    const commandId = input.requestId, options = input.options, text = (key: string) => typeof options[key] === 'string' ? options[key] as string : '';
    const overrides={...(text('model')?{model:text('model')}:{}),...(text('thinking')?{thinking:text('thinking')}:{}),...(typeof options.fast==='boolean'?{fast:options.fast}:{})};
    const reserved = room.events.find(e => (e.event === 'round_planned' || e.event === 'round_resumed') && e.command_id === commandId);
    const pending = room.events.find(e => e.event === 'dispatch_pending' && e.command_id === commandId);
    let result: ControllerCommandResult;
    try {
      if (reserved?.event === 'round_planned' || reserved?.event === 'round_resumed') {
        const line = controllerLine(this.state(room), reserved.line_id)!, round = line.rounds.find(r => r.n === reserved.round)!;
        if (!round.sent) this.kickRound(room, line, round);
        result = { ok: true, line: line.id, agentId: round.agentId, status: round.sent ? round.phase : 'dispatching',receipt:round.receipt??null };
      } else if (pending?.event === 'dispatch_pending') result = { ok: true, line: null, agentId: null, status: 'pending', pendingId: pending.pending_id,receipt:this.state(room).pending.find(p=>p.id===pending.pending_id)?.receipt??null };
      else switch (input.command) {
        case 'plan': result=await this.planCommand(room,text('plan-action'),text('definition'),text('phase'),commandId);break;
        case 'task': result=await this.taskCommand(room,text('task-action'),{task:text('task'),title:text('title'),steps:text('steps'),note:text('note'),reason:text('reason'),after:text('after'),skipRest:options['skip-rest']===true},commandId);break;
        case 'ask': result=await this.askQuestion(room,input,commandId);break;
        case 'dispatch': result = await this.dispatch(room, { title: text('title'), tier: text('tier'), brief: text('brief'), workdir: text('workdir'), ...overrides,...(options.phase===undefined?{}:{phaseNumber:Number(text('phase'))}),...(text('task')?{taskStage:text('task')}:{}) }, undefined, commandId); break;
        case 'rework': result = await this.rework(room, input.line ?? '', text('brief'), options['new-session'] === true, commandId,text('tier'),text('model'),text('note'),text('task'),overrides); break;
        case 'review': result = await this.review(room, input.line ?? '', text('brief'), text('tier') || await this.reviewTier(room), commandId,text('task'),overrides); break;
        case 'resume': result = await this.resume(room, input.line ?? '', commandId); break;
        case 'restart': result = await this.restart(room, input.line ?? '', commandId,text('tier'),text('model'),text('task'),overrides); break;
        case 'stop': result = await this.stop(room, input.line ?? '', commandId); break;
        case 'done': result = await this.done(room, input.line ?? '', { commit: text('commit'), note: text('note') }, commandId); break;
        case 'abandon': result = await this.abandonRound(room, input.line ?? '', text('note') || '总控放弃这一轮', commandId); break;
        case 'status': result = this.status(room, input.line); break;
        default: throw Error('命令尚未就绪');
      }
      result = { ...result, commandId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const effect = room.events.find(e => 'command_id' in e && e.command_id === commandId && ['round_planned', 'round_resumed', 'stop_requested', 'line_finish_requested'].includes(e.event));
      const plan = effect?.event === 'round_planned' ? controllerLine(this.state(room), effect.line_id)?.rounds.find(r => r.n === effect.round) : null;
      if (effect && !plan?.aborted || /timed?\s*out|timeout|connection|disconnected|Plugin stopped|Plugin process exited/i.test(reason)) return { ...this.storedCommandResult(room.id, commandId), error: `结果未确认：${reason}；命令编号 ${commandId}` };
      result = { ok: false, line: input.line, agentId: null, status: 'rejected', commandId, error: reason };
    }
    // R01: a closed room answers every command with 房间已结束 before reading receipts, and its ledger takes none.
    if (room.state.closed) return result;
    try { room.append({ event: 'command_completed', command_id: commandId, result }); }
    catch (error) { return { ...this.storedCommandResult(room.id, commandId), error: `结果未确认：结果记录未写入；命令编号 ${commandId}` }; }
    return result;
  }
  private status(room: Room, id: string | null): ControllerCommandResult {
    const c = this.state(room), line = id ? controllerLine(c, id) : null;
    if (id && !line) return { ok: false, line: id, agentId: null, status: 'rejected', error: '任务线不存在' };
    return { executionPlan:structuredClone(c.executionPlan),ok: true, line: line?.id ?? null, agentId: line ? currentRound(line)?.agentId ?? null : c.agentId, status: line ? currentRound(line)?.phase ?? 'dispatching' : room.state.closed ? 'closed' : 'ready', paused: !!c.paused, lines: (line ? [line] : c.lines).map(l => ({ line: l.id, title: l.title, workdir: l.workdir, phaseNumber:l.phaseNumber??null,status: l.done ? 'done' : currentRound(l)?.phase ?? 'dispatching', rounds: l.rounds.map(r => ({ gitPlanned:r.gitPlanned??null,gitEnded:r.gitEnded??null,callerSource:callerLabel(r.receipt?.callerChecked),receipt:r.receipt??null,round: r.n, role: r.role, agentId: r.agentId, config: r.config, elapsedMs: roundElapsed(r), unobserved: r.unobserved, status: r.phase })) })) };
  }
  state(room: Room): ControllerState {
    if (!room.state.controller) throw Error('这不是总控房间');
    return room.state.controller;
  }
  private askQuestion(room:Room,input:ControllerCommandInput,commandId:string):Promise<ControllerCommandResult>{
    return this.planner.run('plans',async()=>{
      room.assertWritable();this.requireReady();if(room.state.closed)throw Error('房间已结束');
      const c=this.state(room),prior=room.events.find(e=>e.event==='question_asked'&&e.command_id===commandId);
      if(prior?.event==='question_asked')return {ok:true,line:null,agentId:c.agentId,status:'asked',note:askedNote(prior.question_id)};
      try{
        const o=input.options;if(input.line||Object.keys(o).some(k=>!['question','choices','recommend','task','room','home','command-id'].includes(k)))throw Error('ask 的参数不对');
        const spec=questionSpec(o.question,JSON.parse(typeof o.choices==='string'?o.choices:''),o.recommend,o.task??null);
        if(spec.taskId&&!c.tasks?.some(t=>t.id===spec.taskId&&['proposed','active'].includes(t.status)))throw Error('--task 必须是进行中或待确认的任务');
        const n=(c.questions??[]).reduce((m,q)=>Math.max(m,q.n),0)+1,id=`Q${n}`;
        room.append({event:'question_asked',question_id:id,n,question:spec.question,options:spec.options,recommend:spec.recommend,task_id:spec.taskId,command_id:commandId,event_version:1});
        return {ok:true,line:null,agentId:c.agentId,status:'asked',note:askedNote(id)};
      }catch(error){const reason=error instanceof Error?error.message:String(error);throw Error(reason.includes('正确写法：')?reason:`${reason}。正确写法：${ASK_USAGE}`);}
    });
  }
  answerQuestion(room:Room,id:string,key:string,requestId:string):Promise<void>{
    return this.planner.run('plans',async()=>{
      room.assertWritable();this.requireReady();if(room.state.closed)throw Error('房间已结束');
      const q=this.state(room).questions?.find(q=>q.id===id);if(!q)throw Error('问题不存在');
      const prior=room.events.find(e=>e.event==='question_answered'&&e.request_id===requestId);
      if(prior?.event==='question_answered'){if(prior.question_id!==id||prior.key!==key)throw Error('原请求编号的参数不一致');this.questionAnswerNotice(room,prior.question_id);return;}
      if(q.answer!==null)throw Error('已经回答过了');if(!q.options.some(o=>o.key===key))throw Error('选项不存在');
      room.append({event:'question_answered',question_id:id,key,actor:'host',request_id:requestId,event_version:1});
      this.questionAnswerNotice(room,id);
    });
  }
  private questionAnswerNotice(room:Room,id:string):void{
    const c=this.state(room),q=c.questions?.find(q=>q.id===id),noticeId=`answer-${id}`;
    if(room.state.closed||!q?.answer||c.notices.some(n=>n.id===noticeId))return;
    room.append({event:'notice_queued',notice_id:noticeId,message_id:`dr-${room.id}-${noticeId}`,line_id:null,round:null,kind:'host',text:answeredText(q)});
  }
  private planCommand(room:Room,action:string,definition:string,phase:string,commandId:string):Promise<ControllerCommandResult>{
    return this.planner.run('plans',async()=>{
      room.assertWritable();this.requireReady();
      if(this.state(room).tasksRequired)throw Error('这个房间用任务台登记阶段，请改用 task new / task goto（plan 只用于老房间）');
      const c=this.state(room),previous=c.executionPlan;
      const existing=room.events.find(e=>(e.event==='execution_plan_registered'||e.event==='execution_stage_entered')&&e.command_id===commandId);
      if(!existing){
        if(action==='set'){
          if(Buffer.byteLength(definition,'utf8')>65536)throw Error('计划不能超过 64 KiB');
          const next=parsePlan(JSON.parse(definition));validatePlanChange(previous,next);
          room.append({event:'execution_plan_registered',revision:(previous?.revision??0)+1,definition:next,command_id:commandId,event_version:1});
        }else if(action==='enter'){
          const n=Number(phase);
          if(!previous||!Number.isInteger(n)||n<1||n>previous.definition.stages.length)throw Error('请先登记计划，并指定有效阶段');
          if(n<=(previous.active??0))throw Error('阶段只能向前；往回进入需要停下报告');
          room.append({event:'execution_stage_entered',phase:n,previous:previous.active,command_id:commandId,event_version:1});
        }else throw Error('最小版只支持 plan set / plan enter');
      }
      this.withdrawStaleStageNotices(room);
      return {ok:true,line:null,agentId:c.agentId,status:action==='set'?'plan_registered':'stage_entered',executionPlan:structuredClone(c.executionPlan)};
    });
  }
  /** 0.15: a retried task command reports where its task stands now, not the state recorded when it first ran. */
  private currentTaskResult(room:Room,result:ControllerCommandResult):ControllerCommandResult{
    const id=/^(T\d+) /.exec(result.task??'')?.[1],task=id?findTask(this.state(room).tasks,id):undefined;
    return task?{...result,task:taskLine(task)}:result;
  }
  /** 0.15 任务台: every task error says what is wrong, how to write it, and where the task stands. */
  private taskFail(c:ControllerState,action:TaskAction,problem:string,task?:ControllerTask,targetStage?:string):never{
    const open=(c.tasks??[]).filter(t=>t.status==='proposed'||t.status==='active');
    const now=task?taskLine(task):open.length?open.map(t=>`${t.id} ${t.title}（${t.status==='proposed'?'待确认':'进行中'}）`).join('；'):'还没有进行中的任务';
    let usage=TASK_USAGE[action];
    if(task){
      const next=task.stages[stageIndexOf(task,task.current)+1]??task.stages.at(-1)!;
      usage=usage.replace(/\bT\d+(\.\d+)?\b/g,(_id,stage)=>stage?(targetStage??next.id):task.id);
    }
    throw Error(`${problem.replace(/[。\s]+$/u,'')}。正确写法：${usage}。当前：${now}`);
  }
  /** 0.15 任务台: the controller registers and moves its tasks. ls/show only read; the rest write under the planner. */
  private taskCommand(room:Room,action:string,args:{task:string;title:string;steps:string;note:string;reason:string;after:string;skipRest:boolean},commandId:string):Promise<ControllerCommandResult>{
    const c=this.state(room);
    if(!c.tasksRequired)throw Error('这个房间没有启用任务台。正确写法：阶段继续用 plan set --file 计划.json / plan enter 阶段号。当前：0.15 之前建的房间，不登记任务');
    if(!(TASK_ACTIONS as readonly string[]).includes(action))throw Error(`${TASK_ACTION_ERROR}。当前：${(c.tasks??[]).filter(t=>t.status==='proposed'||t.status==='active').map(t=>t.id).join('、')||'还没有进行中的任务'}`);
    const act=action as TaskAction,fail=(problem:string,task?:ControllerTask)=>this.taskFail(c,act,problem,task,act==='goto'?findStage(c.tasks,args.task)?.stage.id:undefined);
    const skippedDoneNote=(t:ControllerTask):string|undefined=>{
      const skipped=t.stages.filter(s=>!s.enteredAt);
      return skipped.length?`已完成；${skipped.map(s=>`${s.id} ${s.name}`).join('、')} 记为没做。`:undefined;
    };
    const reply=(t:ControllerTask,note?:string,status:string=t.status):ControllerCommandResult=>{
      if(act==='done'&&t.status==='done'){
        const unfinished=this.taskLinesNote(room,t.id,true);if(unfinished)note=(note??'')+unfinished;
      }
      return {ok:true,line:null,agentId:c.agentId,status,task:taskLine(t),...(note?{note}:{})};
    };
    const proposedNote=(t:ControllerTask)=>`${t.revision>1?`已改成第 ${t.revision} 版`:`已登记 ${t.id}`}，等主持人在任务台确认。现在只回一句「${t.id} 已${t.revision>1?'改':'排'}好，请确认」就停下，不要开工；确认后插件会通知你。`;
    const need=():ControllerTask=>{const id=args.task.trim().toUpperCase();if(!id)return fail('请写任务编号');return findTask(c.tasks,id)??fail(`没有任务 ${id}`);};
    const steps=():string[]=>{let list:unknown;try{list=JSON.parse(args.steps||'[]');}catch{return fail('阶段列表无效');}if(!Array.isArray(list)||list.some(s=>typeof s!=='string'))return fail('阶段列表无效');return list.map(s=>(s as string).trim());};
    if(act==='ls'){
      const all=c.tasks??[],open=all.filter(t=>t.status==='proposed'||t.status==='active'),closed=all.length-open.length;
      const note=[open.length?'':'没有进行中或待确认的任务',closed?`另有 ${closed} 个已结束（task show Tn 查看）`:''].filter(Boolean).join('；');
      return Promise.resolve({ok:true,line:null,agentId:c.agentId,status:'ready',tasks:open.map(taskLine),...(note?{note}:{})});
    }
    if(act==='show')return Promise.resolve(reply(need()));
    return this.planner.run('plans',async()=>{
      // R01: finishRoom does not wait for the planner, so a command queued behind it re-checks here.
      room.assertWritable();this.requireReady();if(room.state.closed)throw Error('房间已结束');
      // Replay of a command whose task fact is already written: report where the task stands now.
      const prior=room.events.find(e=>e.event.startsWith('task_')&&'command_id' in e&&e.command_id===commandId);
      const replayed=prior&&'task_id' in prior&&typeof prior.task_id==='string'?findTask(c.tasks,prior.task_id):undefined;
      if(replayed)return reply(replayed,act==='new'||act==='steps'?proposedNote(replayed):act==='done'&&prior?.event==='task_done'&&prior.skip_rest?skippedDoneNote(replayed):undefined);
      switch(act){
        case 'new':{
          const title=args.title.trim(),names=steps(),note=args.note.trim();
          const problem=checkTitle(title)??checkStageNames(names)??checkNote(note);if(problem)return fail(problem);
          const same=(c.tasks??[]).find(t=>t.title===title&&(t.status==='proposed'||t.status==='active'));
          if(same)return reply(same,`同名任务 ${same.id} ${same.status==='proposed'?'在等主持人确认':'正在进行'}，没有新建。`,'exists');
          const n=(c.tasks??[]).reduce((m,t)=>Math.max(m,t.n),0)+1,id=`T${n}`;
          room.append({event:'task_proposed',task_id:id,n,title,note,stages:stageIds(id,names.length).map((sid,i)=>({id:sid,name:names[i]!})),command_id:commandId});
          const t=findTask(c.tasks,id)!;return reply(t,proposedNote(t));
        }
        case 'steps':{
          const t=need();
          if(t.status!=='proposed')return fail(t.status==='active'?`${t.id} 已经开工，不能整体重排；中途加阶段用 task add`:`${t.id} 已经结束`,t);
          const names=steps(),note=args.note.trim()||t.note,problem=checkStageNames(names)??checkNote(note);if(problem)return fail(problem,t);
          if(note===t.note&&names.join('\n')===t.stages.map(s=>s.name).join('\n'))return reply(t,`阶段没有变化，仍是第 ${t.revision} 版。`);
          room.append({event:'task_revised',task_id:t.id,revision:t.revision+1,title:t.title,note,stages:stageIds(t.id,names.length).map((sid,i)=>({id:sid,name:names[i]!})),command_id:commandId});
          return reply(t,proposedNote(t));
        }
        case 'goto':{
          const id=args.task.trim().toUpperCase(),hit=findStage(c.tasks,id);
          if(!hit)return fail(id?`没有阶段 ${id}`:'请写阶段编号',findTask(c.tasks,taskIdOfStage(id)??''));
          const t=hit.task;
          if(t.status!=='active')return fail(t.status==='proposed'?`${t.id} 还在等主持人确认，确认后从第 1 个阶段开始`:`${t.id} 已经结束`,t);
          if(t.current===hit.stage.id)return reply(t,`已经在 ${hit.stage.id}。`);
          const back=hit.index<stageIndexOf(t,t.current),reason=args.reason.trim();
          if(back&&!reason)return fail(`${hit.stage.id} 在当前阶段 ${t.current} 之前，往回走要写一句原因（--reason）`,t);
          const problem=checkReason(reason,false);if(problem)return fail(problem,t);
          const skipped=back?'':skippedStageNote(t,hit.stage.id);
          room.append({event:'task_stage_entered',task_id:t.id,stage_id:hit.stage.id,previous:t.current,actor:'controller',reason:reason||null,command_id:commandId,request_id:null});
          return reply(t,skipped||undefined);
        }
        case 'add':{
          const t=need(),name=args.title.trim(),after=args.after.trim().toUpperCase()||null;
          if(t.status!=='active')return fail(t.status==='proposed'?`${t.id} 还没开工；开工前改阶段用 task steps ${t.id}`:`${t.id} 已经结束`,t);
          const problem=checkStageNames([name]);if(problem)return fail(problem,t);
          if(t.stages.some(s=>s.name===name))return fail(`${t.id} 已有阶段「${name}」`,t);
          if(after&&!t.stages.some(s=>s.id===after))return fail(`${t.id} 没有阶段 ${after}`,t);
          if(t.stages.length>=20)return fail('阶段太多（最多 20 个）',t);
          const sid=`${t.id}.${t.nextStage}`;
          room.append({event:'task_stage_added',task_id:t.id,stage_id:sid,name,after,command_id:commandId});
          return reply(t,`已加 ${sid} ${name}；开始做用 task goto ${sid}，派活用 --task ${sid}。`);
        }
        case 'done':{
          const t=need();if(t.status==='done')return reply(t,`${t.id} 已经完成。`);
          if(t.status!=='active')return fail(t.status==='proposed'?`${t.id} 还没开工；不做了用 task drop ${t.id} --reason 原因`:`${t.id} 已经结束`,t);
          const blocked=this.taskCompletionBlock(room,t.id);if(blocked)return fail(blocked,t);
          const last=isLastStage(t),current=stageIndexOf(t,t.current),later=t.stages.slice(current+1);
          if(!last&&!args.skipRest)return fail(`${t.id} 还没到最后一个阶段（当前 ${t.current} ${t.stages[current]!.name}，后面还有 ${later.map(s=>`${s.id} ${s.name}`).join('、')}）。后面的阶段你已经做了的，先 task goto ${later[0]!.id} 登记再 task done；确实不再做了，才加 --skip-rest`,t);
          const note=last?undefined:skippedDoneNote(t);
          room.append({event:'task_done',task_id:t.id,actor:'controller',skip_rest:!last,command_id:commandId,request_id:null});
          return reply(t,note);
        }
        case 'drop':{
          const t=need();if(t.status==='dropped')return reply(t,`${t.id} 已经放弃。`);
          if(t.status!=='proposed'&&t.status!=='active')return fail(`${t.id} 已经结束`,t);
          const reason=args.reason.trim(),problem=checkReason(reason,true);if(problem)return fail(problem,t);
          room.append({event:'task_dropped',task_id:t.id,actor:'controller',reason,command_id:commandId,request_id:null});
          return reply(t);
        }
      }
      return fail('task 动作无效');
    });
  }
  /** 0.15 任务台: the host's corrections from the panel. Each one is recorded and told to the controller. */
  hostTask(room:Room,op:string,p:{task:string;stage:string;revision:number;title:string;reason:string},requestId:string):Promise<{task:string;duplicate?:boolean}>{
    return this.planner.run('plans',async()=>{
      this.requireReady();room.assertWritable();
      const c=this.state(room);if(!c.tasksRequired)throw Error('这个房间没有启用任务台');
      const prior=room.events.find(e=>e.event.startsWith('task_')&&(e as {request_id?:unknown}).request_id===requestId) as {task_id?:string}|undefined;
      const replayed=prior?.task_id?findTask(c.tasks,prior.task_id):undefined;
      // R02: a retry after the fact was written but before its notice was queued still wakes the controller.
      if(replayed){this.hostTaskNotice(room,requestId);return {task:taskLine(replayed),duplicate:true};}
      if(room.state.closed)throw Error('房间已结束');
      const t=findTask(c.tasks,p.task??'');if(!t)throw Error('任务不存在');
      const open=t.status==='proposed'||t.status==='active';
      const closed=()=>Error(`${t.id} 已经${t.status==='done'?'完成':t.status==='proposed'?'在等确认':'结束'}，这个操作不适用`);
      switch(op){
        case 'confirm':
          if(t.status!=='proposed')throw closed();
          if(p.revision!==t.revision)throw Error(`总控已经改成第 ${t.revision} 版，请看新版后再确认`);
          room.append({event:'task_confirmed',task_id:t.id,revision:t.revision,actor:'host',request_id:requestId});break;
        case 'decline':
          if(t.status!=='proposed')throw closed();
          room.append({event:'task_declined',task_id:t.id,actor:'host',request_id:requestId});break;
        case 'goto':{
          if(t.status!=='active')throw closed();
          const hit=findStage(c.tasks,p.stage??'');if(!hit||hit.task!==t)throw Error(`${t.id} 没有阶段 ${p.stage??''}`);
          if(hit.stage.id===t.current)return {task:taskLine(t)};
          const reason=(p.reason??'').trim()||(hit.index<stageIndexOf(t,t.current)?'主持人调回':''),problem=checkReason(reason,false);if(problem)throw Error(problem);
          room.append({event:'task_stage_entered',task_id:t.id,stage_id:hit.stage.id,previous:t.current,actor:'host',reason:reason||null,command_id:null,request_id:requestId});break;
        }
        case 'done':
          if(t.status!=='active')throw closed();
          {const blocked=this.taskCompletionBlock(room,t.id);if(blocked)throw Error(blocked);}
          room.append({event:'task_done',task_id:t.id,actor:'host',skip_rest:!isLastStage(t),command_id:null,request_id:requestId});break;
        case 'rename':{
          if(!open)throw closed();
          const title=(p.title??'').trim(),problem=checkTitle(title);if(problem)throw Error(problem);
          if(title===t.title)return {task:taskLine(t)};
          room.append({event:'task_renamed',task_id:t.id,title,actor:'host',request_id:requestId});break;
        }
        case 'drop':{
          if(!open)throw closed();
          const reason=(p.reason??'').trim(),problem=checkReason(reason,false);if(problem)throw Error(problem);
          room.append({event:'task_dropped',task_id:t.id,actor:'host',reason:reason||'未写原因',command_id:null,request_id:requestId});break;
        }
        default: throw Error('任务操作不存在');
      }
      this.hostTaskNotice(room,requestId);
      return {task:taskLine(t)};
    });
  }
  /** Gate new completions at both command entry points; historical ledgers remain replayable. */
  private taskCompletionBlock(room:Room,taskId:string):string|null{
    const c=this.state(room),belongs=(stage:string|undefined)=>stage?.startsWith(taskId+'.');
    const note=this.taskLinesNote(room,taskId,false);if(note)return note;
    const pending=c.pending.filter(p=>belongs(p.input.taskStage)&&(p.decision===null||p.decision===true&&!p.dispatchError&&!c.lines.some(l=>l.rounds.some(r=>r.approvalPendingId===p.id))));
    return pending.length?`${taskId} 还有待批准或待派出的任务线（${pending.map(p=>p.input.title).join('、')}）；先处理派活申请`:null;
  }
  private taskLinesNote(room:Room,taskId:string,ended:boolean):string|null{
    const belongs=(stage:string|undefined)=>taskIdOfStage(stage??'')===taskId;
    const lines=this.state(room).lines.filter(l=>!l.done&&(belongs(l.taskStage)||l.rounds.some(r=>belongs(r.taskStage))));
    if(!lines.length)return null;
    const delivered=lines.find(l=>linePhase(l)==='delivered'),waiting=lines.some(l=>['dispatching','running','checking','queued','permission','pending'].includes(linePhase(l))),stopped=lines.find(l=>['error','interrupted','stopped','canceled'].includes(linePhase(l)));
    let note=`这个任务还有任务线没收尾：${lines.map(l=>`${l.id}（${LINE_VIEW_LABEL[linePhase(l)]}）`).join('、')}。`;
    if(delivered)note+=`核对通过就 done ${delivered.id}；不通过就${ended?'向主持人说明（任务已结束，不能再在它下面返工）':` rework ${delivered.id}`}。`;
    if(waiting)note+='还没交付的线，等交付后再 done。';
    if(stopped)note+=currentRound(stopped)?.aborted?`本轮已中止，核对并清理残留后 done ${stopped.id}。`:`出错、被打断或已停止的线，不再需要就 abandon ${stopped.id}，无残留再 done ${stopped.id}。`;
    return note;
  }
  /** R02: the notice for one host task action. Its id comes from the request, so a retry adds a missing one and never a second. */
  private hostTaskNotice(room:Room,requestId:string):void{
    const c=this.state(room),id=`system-task-${requestId}`;
    if(room.state.closed||c.notices.some(n=>n.id===id))return;
    const e=room.events.find(x=>x.event.startsWith('task_')&&(x as {request_id?:unknown}).request_id===requestId);
    const t=e&&'task_id' in e?findTask(c.tasks,String(e.task_id)):undefined;if(!e||!t)return;
    const name=`${t.id}「${t.title}」`;let text:string;
    switch(e.event){
      case 'task_confirmed':{const first=t.stages[0]!;text=`主持人已确认 ${name}（第 ${e.revision} 版，${t.stages.length} 个阶段），从 ${first.id} ${first.name} 开始。`;break;}
      case 'task_declined':text=`主持人选择不建 ${name}：这件事按普通对话处理，不要再登记成任务。`;break;
      case 'task_stage_entered':{const stage=t.stages.find(s=>s.id===e.stage_id);text=`主持人把 ${name}跳到 ${e.stage_id} ${stage?.name??''}${e.reason?`（${e.reason}）`:''}。`;break;}
      case 'task_done':text=`主持人把 ${name}标为完成。${e.skip_rest?'后面的阶段不再做。':''}`;break;
      case 'task_renamed':text=`主持人把 ${t.id} 改名为「${e.title}」。`;break;
      case 'task_dropped':text=`主持人放弃了 ${name}${e.reason&&e.reason!=='未写原因'?`：${e.reason}`:''}。`;break;
      default:return;
    }
    room.append({event:'notice_queued',notice_id:id,message_id:`dr-${room.id}-${id}`,line_id:null,round:null,kind:'system',text});
  }
  /** 0.15: the task stage a dispatch serves. An explicit --task wins, then the line's latest round, then the line itself. */
  private servedStage(room:Room,input:DispatchInput):{taskId:string;stageId:string;advance:boolean}|null{
    const c=this.state(room),explicit=input.taskStage?.trim().toUpperCase()||'';
    if(!c.tasksRequired){if(explicit)throw Error('这个房间没有启用任务台，派活不要带 --task');return null;}
    const line=input.line?controllerLine(c,input.line):undefined;
    const stageId=explicit||line?.rounds.at(-1)?.taskStage||line?.taskStage||'';
    if(!stageId)throw Error('派活必须注明任务阶段：加 --task T3.2（阶段编号用 task ls 查）');
    const hit=findStage(c.tasks,stageId);
    if(!hit)throw Error(`没有阶段 ${stageId}；阶段编号用 task ls 查`);
    const task=hit.task,current=stageIndexOf(task,task.current);
    if(task.status==='proposed')throw Error(`${task.id} 还在等主持人确认，确认后才能派活。当前：${taskLine(task)}`);
    if(task.status!=='active')throw Error(`${task.id} 已经结束，不能再派活。当前：${taskLine(task)}`);
    if(hit.index<current)throw Error(`${hit.stage.id} 在当前阶段 ${task.current} 之前：改用 --task ${task.current}，或先 task goto ${hit.stage.id} --reason 原因。当前：${taskLine(task)}`);
    return {taskId:task.id,stageId:hit.stage.id,advance:hit.index>current};
  }
  reconcileStage(room:Room):void{
    if(room.readOnlyReason||room.state.closed)return;
    const c=this.state(room),plan=c.executionPlan;
    if(!stageReady(plan,c.lines,c.pending))return;
    const members=c.lines.filter(l=>l.phaseNumber===plan!.active),hint=`${plan!.revision}-${plan!.active}-${sha256(members.map(l=>l.id).sort().join(',')).slice(0,16)}`;
    if(plan!.readyHint!==hint)room.append({event:'execution_stage_ready',phase:plan!.active!,hint,line_ids:members.map(l=>l.id),event_version:1});
    const id=`stage-ready-${hint}`;
    if(!c.notices.some(n=>n.id===id))room.append({event:'notice_queued',notice_id:id,message_id:`dr-${room.id}-${id}`,line_id:null,round:null,kind:'system',text:`阶段 ${plan!.active} 的线都完成了，向主持人汇报并等他明确说继续，再 plan enter。没有主持人明确同意，不进入下一阶段；先查 status。`});
  }
  private withdrawStaleStageNotices(room:Room):void{
    const c=this.state(room),active=c.executionPlan?.active;
    for(const n of c.notices.filter(n=>n.status==='queued'&&!n.sending&&n.id.startsWith('stage-ready-'))){
      const hint=room.events.find(e=>e.event==='execution_stage_ready'&&n.id==='stage-ready-'+e.hint);
      if(!hint||hint.event!=='execution_stage_ready'||hint.phase===active)continue;
      const members=n.prepared?.memberIds??[n.id];
      if(members.some(id=>c.notices.some(item=>item.id===id&&(item.sending||item.status==='unknown'))))continue;
      if(n.prepared)room.append({event:'notice_unprepared',notice_id:n.id,member_ids:members,event_version:1});
      room.append({event:'notice_withdrawn',notice_id:n.id,reason:'阶段已变化，旧提示作废'});
    }
  }
  attentionView(room:Room,agents=this.attentionAgents){return room.state.closed?{items:[],count:0}:projectAttention(this.state(room),agents);}
  reconcilePermissions(room:Room,agents:Map<string,AgentBrief>):void{
    this.attentionAgents=agents;if(room.readOnlyReason||room.state.closed)return;
    for(const line of this.state(room).lines){const round=currentRound(line);if(line.done||round?.phase!=='permission'||!round.agentId)continue;
      const agent=agents.get(round.agentId);if(agent&&!agent.archivedAt&&((agent.rawStatus??agent.status)==='running'||agent.activeTurnId))continue;
      room.append({event:'round_interrupted',line_id:line.id,round:round.n,action:'批准已失效：会话已不在跑，转为中断待核',elapsed_ms:roundElapsed(round),permission_expired:true});
      this.withdrawQuiet(room,line,round);
      this.notifyRound(room,line,round,'interrupted');
    }
  }
  onArchived(agentId: string): void {
    for (const room of this.store.rooms.values()) if (!room.readOnlyReason && !room.state.closed && room.state.controller?.agentId === agentId && !room.state.controller.archived) room.append({ event: 'controller_archived', agent_id: agentId });
  }
  async introduction(room: Room): Promise<string> {
    const first=room.events[0],legacy=first?.event==='room_created'&&first.protocol!=='controller-2';
    // 0.15: task rooms get the 任务与阶段 rules; 0.12–0.14 rooms keep plan set / plan enter.
    const role=legacy?'controller-1':this.state(room).tasksRequired?'controller-tasks':'controller';
    const template = this.catalog.roles[role];
    if (!template) throw Error(`缺少总控说明模板 templates/roles/${role}.md`);
    const commandTemplate=this.commandPath.endsWith('.mjs')?template.replaceAll('"{{command}}"','node "{{command}}"'):template;
    const text=commandTemplate.replaceAll('{{command}}', this.commandPath).replaceAll('{{room}}', room.id).replaceAll('{{rules}}', this.rulesText(await this.effectiveRules(room)));
    return legacy?text:openingEnvelope(room.id,text);
  }
  rulesText(rules: ControllerRules): string {
    return [
      ...rules.tiers.map(t => `- ${t.name}：${t.purpose}；${t.provider}/${t.model}；思考 ${t.thinking ?? '默认'}；权限 ${t.mode ?? '默认'}；快速档默认 ${t.fast ? '开' : '关'}${!t.terminal ? '；关闭终端' : ''}${t.approval ? '；派前要主持人同意' : ''}${t.independent ? '；独立会话，只给任务单和副本' : ''}${t.unchecked ? '；配置未核对' : ''}`),
      ...rules.temporary.filter(t => t.enabled).map(t => `- 临时指令（${t.since} 起）：${t.name}；${t.kind === 'remap' ? `${t.from} → ${t.to}；` : ''}${t.text}`),
      `- 自动套用：同时最多 ${rules.policies.maxRunning} 条；返工原会话空闲阈值 ${rules.policies.reworkIdleMs / 60000} 分钟，上下文阈值 ${rules.policies.reworkTokens} tokens（仅取得到时判断）。`,
      `- 自动核对新轮次：回报章节与最终回复各不超过 ${rules.policies.reportChars} 字。`,
      ...rules.guidance.filter(g => !['同时在跑', '一条线一个会话', '回报长度'].includes(g.name)).map(g => `- ${g.application === 'auto' ? '自动套用' : '写进说明'} · ${g.name}：${g.text}`),
    ].join('\n');
  }
  resetIntro(room: Room, reason: string, requestId?: string): void { room.append({ event: 'controller_intro_reset', reason, request_id: requestId ?? null }); }
  async validateDispatch(room: Room, input: DispatchInput, role: RoundRole = 'implementation', exceptLineId?: string, frozenConfig?: TierRule): Promise<{ config: TierRule; workdir: string; brief: string; inline: boolean }> {
    room.assertWritable();
    const c = this.state(room);
    if (room.state.closed) throw Error('房间已结束');
    if(input.phaseNumber!==undefined && (!Number.isInteger(input.phaseNumber)||input.phaseNumber<1||input.phaseNumber!==c.executionPlan?.active))throw Error('派活阶段必须是已进入的当前阶段');
    const config = frozenConfig ? { ...frozenConfig } : applyTierOverrides(resolveTier(await this.effectiveRules(room), input.tier, role),input);
    if (!input.title?.trim()) throw Error('请填写任务线标题');
    if (!path.isAbsolute(input.workdir ?? '')) throw Error('工作目录必须使用绝对路径');
    if (!path.isAbsolute(input.brief ?? '')) throw Error('任务单必须使用绝对路径');
    if (!input.workdir || !fs.existsSync(input.workdir) || !fs.statSync(input.workdir).isDirectory()) throw Error('工作目录不存在');
    const workdir = this.validateLocation(room, input.workdir, exceptLineId, true);
    if (!input.brief || !fs.existsSync(input.brief) || !fs.statSync(input.brief).isFile()) throw Error('任务单文件不存在');
    return { config, workdir, brief: fs.realpathSync.native(path.resolve(input.brief)), inline: fs.statSync(input.brief).size <= 200 * 1024 };
  }
  private validateLocation(room: Room, dir: string, exceptLineId: string | undefined, capacity: boolean): string {
    const c = this.state(room), workdir = fs.realpathSync.native(path.resolve(dir)), key = canonicalDirectory(workdir), main = canonicalDirectory(room.state.projectDir);
    if (containsDirectory(main, key) || containsDirectory(key, main)) throw Error('工作目录不能等于主工作区、位于主工作区里面或包含主工作区');
    if (capacity && c.lines.filter(l => l.id !== exceptLineId && isActiveRound(currentRound(l))).length >= c.rules.policies.maxRunning) throw Error(`已达到并行上限 ${c.rules.policies.maxRunning} 条`);
    for (const other of this.store.rooms.values()) for (const line of other.state.controller?.lines ?? []) {
      if (other.id === room.id && line.id === exceptLineId || !isActiveRound(currentRound(line))) continue;
      const otherKey = canonicalDirectory(line.workdir);
      if (containsDirectory(key, otherKey) || containsDirectory(otherKey, key)) throw Error(`工作目录与任务线 ${line.id} 的目录重叠`);
    }
    return workdir;
  }
  async setPaused(room:Room,paused:boolean,baseSeq:number,requestId:string):Promise<void>{
    await this.sends.run(this.state(room).agentId??room.id,()=>this.planner.run('plans',async()=>{
      this.requireReady();room.assertWritable();if(room.state.closed)throw Error('房间已结束');
      if(room.events.some(e=>e.event==='room_pause_changed'&&e.request_id===requestId))return;
      this.assertBase(room,baseSeq);if(!!this.state(room).paused===paused)return;
      room.append({event:'room_pause_changed',paused,actor:'host',request_id:requestId});
      this.queueSystem(room,paused?'主持人暂停了整个房间；正在跑的任务线继续，回报保留排队。':'主持人恢复了房间；保留的回报按合并通知送总控。');
    }));
    if(!paused)for(const line of this.state(room).lines){const round=currentRound(line);if(round&&!round.sent&&!round.aborted)this.kickRound(room,line,round);}
  }
  async dispatch(room: Room, input: DispatchInput, approvedConfig?: TierRule, commandId?: string,pendingId?:string): Promise<LineResult> {
    room.assertWritable();
    this.requireReady();
    return this.dispatchInternal(room, input, approvedConfig, commandId,false,pendingId);
  }
  // 0.18 presets: r2 recheck mutable lifecycle after preflight awaits, before any planning facts.
  private assertDispatchCurrent(room:Room,input:DispatchInput){
    room.assertWritable();const c=this.state(room);
    if(room.state.closed||c.closeIntent)throw Error('房间已结束或正在关闭');
    if(c.paused)throw Error('房间已暂停');
    if(input.phaseNumber!==undefined&&input.phaseNumber!==c.executionPlan?.active)throw Error('派活阶段必须是已进入的当前阶段');
    if(input.line){const line=controllerLine(c,input.line);if(!line||line.done||line.finish)throw Error('任务线不存在或已完成');}
    return this.servedStage(room,input);
  }
  private async dispatchInternal(room: Room, input: DispatchInput, approvedConfig?: TierRule, commandId?: string, recovering = false,approvalPendingId?:string): Promise<LineResult> {
    let plan: { line: ControllerLine; round: ControllerRound } | null = null;
    let pendingId: string | undefined, skipped = '';
    await this.resources.run('resources',()=>this.planner.run('plans', async () => {
      try {
        if(this.state(room).paused)throw Error('房间已暂停');
        if (!recovering) this.requireReady();
        else if (!this.adapter.connected()) throw Error('守护进程连接未就绪');
        const existing = commandId && room.events.find(e => e.event === 'round_planned' && e.command_id === commandId);
        if (existing && existing.event === 'round_planned') { const line = controllerLine(this.state(room), existing.line_id)!; plan = { line, round: line.rounds.find(r => r.n === existing.round)! }; return; }
        if(approvalPendingId&&!await this.approvalValid(room,approvalPendingId)){this.assertDispatchCurrent(room,input);pendingId=approvalPendingId;return;}
        const role = input.role ?? 'implementation',rules=await this.effectiveRules(room);
        const resolved=approvedConfig??applyTierOverrides(resolveTier(rules,input.tier,role),input);
        const verified = await this.validateDispatch(room, input, role, input.line, resolved);
        const config = approvedConfig ? { ...approvedConfig } : verified.config;
        this.assertDispatchCurrent(room,input);
        await this.assertTaskModel(config.provider,config.model);
        await this.adapter.assertProvider(config.provider); await this.assertRole(config.provider,'task');
        const check=await this.checkConfig(config.provider,config);
        if (config.approval && !approvedConfig) {
          config.thinking = check.thinking; config.unchecked = check.unchecked; config.name = tierDisplayName(config.alias, check.displayName, config.name);
          pendingId = `pending-${randomUUID()}`;
          const controller=this.state(room),agent=controller.agentId?(await this.adapter.listAgents({fresh:true})).get(controller.agentId):undefined;
          const batchId=sha256(`${room.id}/${controller.agentId}/${agent?.activeTurnId??agent?.lastUserMessageAt??controller.turns.at(-1)?.seq??'opening'}`).slice(0,24);
          const served=this.assertDispatchCurrent(room,input);
          room.append({ event: 'dispatch_pending', pending_id: pendingId,batch_id:batchId, input: { ...input, workdir: verified.workdir, brief: verified.brief, ...(served ? { taskStage: served.stageId } : {}) }, config, ...(commandId ? { command_id: commandId } : {}) });
          const requested=rules.tiers.find(t=>t.name===input.tier||t.alias===input.tier);room.append({event:'pending_receipt_planned',pending_id:pendingId,receipt:{callerChecked:callerFact(room.events,commandId),remapChain:resolveTierTrace(rules,input.tier,role,input.fast).chain,requested:{tier:input.tier,model:input.model??requested?.model??null,config:requested?applyTierOverrides(requested,input):null},effective:{...config},actual:null,session:'尚未决定',commandId:commandId??null}});
          this.queueSystem(room, `派活「${input.title}」待主持人同意（${config.name}）。`);
          return;
        }
        const c = this.state(room);
        const reserved = commandId && room.events.find(e => e.event === 'line_created' && e.command_id === commandId);
        let line = input.line ? controllerLine(c, input.line) : reserved && reserved.event === 'line_created' ? controllerLine(c, reserved.line_id) : undefined;
        if (input.line && (!line || line.done || line.finish)) throw Error('任务线不存在或已完成');
        if (line) {
          const agents=await this.adapter.listAgents({fresh:true});
          if (dispatchInFlight(currentRound(line)) || lineHasUnsettledExecution(line,agents)) throw Error('这条线正在运行、尚未确认结束或仍有残留进程，请先停止');
        }
        const previous = line && currentRound(line);
        const transport = this.adapter.transport ? await this.adapter.transport(config.provider) : providerTransport(config.provider);
        if (transport.transport !== 'non-acp') { config.terminal = false; config.terminalSafe = true; config.terminalReason = transport.source; }
        if (transport.transport === 'unknown') config.unchecked = true;
        const reuse= input.reuseAgentId?line?.rounds.findLast(r=>r.agentId===input.reuseAgentId):previous;
        const metadata=reuse?.agentId?await this.adapter.agentMetadata(reuse.agentId):null;
        const served=this.assertDispatchCurrent(room,input);
        // 0.15: a dispatch that names a later stage moves the task there first; the ledger only takes the current stage.
        if (served?.advance) { const task = findTask(c.tasks, served.taskId)!; skipped = skippedStageNote(task, served.stageId); room.append({ event: 'task_stage_entered', task_id: task.id, stage_id: served.stageId, previous: task.current, actor: 'dispatch', reason: null, command_id: commandId ?? null, request_id: null }); }
        if (!line) {
          const n = Math.max(0, ...c.lines.map(l => l.n)) + 1;
          room.append({ event: 'line_created', line_id: `L${n}`, n, title: input.title, workdir: verified.workdir, tier: input.tier,...(input.phaseNumber===undefined?{}:{phase_number:input.phaseNumber}),...(served?{task_stage:served.stageId}:{}),...(approvalPendingId?{pending_id:approvalPendingId}:{}), ...(commandId ? { command_id: commandId } : {}) });
          line = c.lines.at(-1)!;
        }
        const sameConfig=!!reuse&&(['provider','model','thinking','mode','fast','terminal','independent'] as const).every(k=>reuse.config[k]===config[k]);
        const safeReuse = transport.transport === 'non-acp' || !!previous && !!previous.startedAt && previous.config.terminal === false && previous.config.terminalSafe === true;
        const newSession = !reuse || role === 'review' || !!input.newSession || !safeReuse || config.independent || config.provider!==reuse.config.provider || config.terminal!==reuse.config.terminal || !!metadata?.archivedAt || !metadata || !this.adapter.isLive(metadata.id)&&!sameConfig;
        let sessionName:{title:string;prefsVersion:number;date:string;role:string}|null=null;
        if(newSession){const prefs=this.sessionPrefs(),date=shanghaiDate(this.clock()),restarted=room.events.some(e=>e.event==='command_accepted'&&e.command_id===commandId&&e.input.command==='restart'),reworks=line.rounds.filter(r=>r.role==='implementation'&&r.sessionName?.role!=='重新开始').length,roleName=restarted?'重新开始':role==='review'?'终验':reworks===0?'实施':'返工 '+reworks;const duplicateRole=roleName&&(config.name===roleName||config.name.endsWith(' · '+roleName));const title=renderSessionName(prefs.values.taskName,{房间:room.state.shortName,线号:line.id,标题:line.title,角色:duplicateRole?'':roleName,谁:config.name,轮:String((previous?.n??0)+1),日期:date}).replace(/\s*·\s*·/g,' ·');sessionName={title,prefsVersion:prefs.prefsVersion,date,role:roleName};}
        const text = this.taskMessage(verified.brief, verified.inline, verified.workdir, role, c.rules.policies.reportChars,line.id)+`\n档位：${input.tier}；本次覆盖：${config.overrides?JSON.stringify(config.overrides):'无'}`+(input.note?"\n\n返工说明："+input.note:"");
        room.append({ event: 'round_planned', report_chars:c.rules.policies.reportChars, line_id: line.id, round: (previous?.n ?? 0) + 1, role, config, requested_tier: input.tier, note: input.note ?? '', brief: verified.brief, text, create_key: `line-create-${randomUUID()}`, message_id: `dr-line-${randomUUID()}`, main_digest: null, new_session: newSession, ...(!newSession && reuse?.agentId ? { reuse_agent_id: reuse.agentId } : {}), ...(served ? { task_stage: served.stageId } : {}), ...(commandId ? { command_id: commandId } : {}) });
        if(sessionName)room.append({event:'round_session_name_planned',line_id:line.id,round:currentRound(line)!.n,title:sessionName.title,prefs_version:sessionName.prefsVersion,date:sessionName.date,role:sessionName.role});
        if(approvalPendingId)room.append({event:'round_approval_linked',line_id:line.id,round:currentRound(line)!.n,pending_id:approvalPendingId});
        const requested=rules.tiers.find(t=>t.name===input.tier||t.alias===input.tier);
        room.append({event:'round_receipt_planned',line_id:line.id,round:currentRound(line)!.n,receipt:{callerChecked:callerFact(room.events,commandId),remapChain:resolveTierTrace(rules,input.tier,role,input.fast).chain,requested:{tier:input.tier,model:input.model??requested?.model??null,config:requested?applyTierOverrides(requested,input):null},effective:{...config},actual:null,session:newSession?'新会话':'原会话',commandId:commandId??null}});
        plan = { line, round: currentRound(line)! };
      } catch (error) {
        if(room.state.closed)throw error;
        const reason = error instanceof Error ? error.message : String(error);
        room.append({ event: 'dispatch_rejected', input, reason, ...(commandId ? { command_id: commandId } : {}) }); this.queueSystem(room, `派活被拒：${reason}`); throw error;
      }
    }));
    if (!plan) return { ok: true, line: input.line ?? null, agentId: null, status: 'pending', pendingId,receipt:this.state(room).pending.find(p=>p.id===pendingId)?.receipt??null };
    const planned = plan as { line: ControllerLine; round: ControllerRound };
    this.kickRound(room, planned.line, planned.round);
    // F2-I4: acting on a failed line clears the room-level error banner.
    if (input.line) this.roomErrors.delete(room.id);
    if(planned.round.approvalPendingId&&this.state(room).pending.find(p=>p.id===planned.round.approvalPendingId)?.decision===null)return {ok:true,line:planned.line.id,agentId:null,status:'pending',pendingId:planned.round.approvalPendingId};
    return { ok: true, line: planned.line.id, agentId: planned.round.agentId, status: planned.round.sent?planned.round.phase:'dispatching',receipt:planned.round.receipt??null, ...(skipped ? { note: skipped } : {}) };
  }
  queueSystem(room: Room, text: string): void {
    const id = `system-${randomUUID()}`;
    room.append({ event: 'notice_queued', notice_id: id, message_id: `dr-${id}`, line_id: null, round: null, kind: 'system', text });
  }
  taskMessage(brief: string, inline: boolean, workdir: string, role: RoundRole, chars: number, line='Lx'): string {
    const content = inline ? fs.readFileSync(brief, 'utf8').replace(/^\uFEFF/, '') : '任务单超过 200 KiB，请直接读取上述路径的全文。';
    const agreement=role==='review'
      ? `本轮为独立终验。独立重跑任务单验收用例，查看实际改动和执行证据，不采信实施方自测结论；不扩大范围、不改被验收源码。报告写明有没有亲自重跑，没重跑写原因。开工和交付前各用 git -C 核 HEAD、状态。在工作目录写 REVIEW.md，首行「验收对象：${line} @ <完整对象号>，git status 干净/不干净」；非仓库写不适用，不编造对象号。末行「结论: 通过」或「结论: 不通过」。`
      : `本轮为实施。在工作目录写 DELIVERY.md，含「回报」一节不超过 ${chars} 字；末行「自检退出码: <数字>」。需总控拍板时，回报卡点和所需决定，结束本轮，自检退出码非零。写完 DELIVERY.md 即结束本轮，不再自行改动；再改须经总控返工。`;
    return `任务单：${brief}\n工作目录：${workdir}\n\n${content}\n\n## 插件追加的工作范围\n${WORK_SCOPE_NOTE}\n\n## 插件追加的结果约定\n不要读 D:\\Obsidian\\AIMemory 和任何 memory 目录；全局指令要求读时，以本说明为准。\n${agreement}\n结果文件必须含非空的「## 回报」章节；该章节正文与最终回复各不超过 ${chars} 字（按 Unicode 字符计数，统一换行并去掉首尾空白，内部空白计入）。证据放其他章节；最终回复仅结果和路径，发送前核对字数。超限或缺失会记为机械核对不通过。\n机械核对不代替总控判断。`;
  }
  kickRound(room: Room, line: ControllerLine, round: ControllerRound): void {
    if (round.aborted || round.sent) return;
    void this.roomJobs.run(room.id, () => this.ensureRound(room, line, round)).catch(error => {
      const reason = error instanceof Error ? error.message : String(error);
      // m6 (0.13.2): a send that fails after the host stopped the round is an abort, not a dispatch failure.
      try { if (!round.aborted && !round.sent && !round.dispatchUnknown && !room.readOnlyReason && stoppedBeforeSend(room, line, round)) { room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: round.agentId, reason: STOPPED_UNSENT }); return; } } catch { /* record-only guard */ }
      try { if (!round.aborted && !round.sent && !round.dispatchUnknown && !room.readOnlyReason) room.append({ event: 'round_progress', line_id: line.id, round: round.n, phase: 'error', action: '派出失败，待处理：' + hostErrorText(reason) + (hostErrorText(reason) === reason ? '' : `（原文：${reason}）`) }); } catch { /* record-only guard */ }
      if (!round.aborted) this.reportError(`${line.id} 第 ${round.n} 轮没派出去：${hostErrorText(reason)}。到这条线返工、改派或放弃后，这条提示自动消失。`, room.id, {line:line.id,round:round.n});
    });
  }
  async ensureRound(room: Room, line: ControllerLine, round: ControllerRound): Promise<void> {
    const startStep = (step: DispatchStep): void => {
      // Retries keep the original clock; resuming a sent round is not another dispatch.
      if (!round.dispatchProgress?.starts[step] && !round.dispatchProgress?.sentAt && !round.sent)
        room.append({ event: 'round_step_started', line_id: line.id, round: round.n, step });
    };
    const guard = async (): Promise<boolean> => {
      if (!round.sent && round.approvalPendingId && !await this.approvalValid(room, round.approvalPendingId, round, line)) return false;
      room.assertWritable();
      // C02 (0.13.2): every side-effect boundary re-checks that the line and room still want this round.
      if (line.done || line.finish || room.state.closed || this.state(room).closeIntent) {
        if (!round.sent && !round.aborted) room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: round.agentId, reason: room.state.closed || this.state(room).closeIntent ? '房间已结束，不再派出' : '任务线已完成，不再派出' });
        return false;
      }
      if (this.state(room).paused && !round.sent) return false;
      if (round.aborted) throw Error(`本轮派活已中止：${round.aborted}`);
      return true;
    };
    await this.creating.run(`${room.id}/${line.id}/${round.n}`, async () => {
      if (!await guard() || round.sent) return;
      if (!room.events.some(e => e.event === 'round_config_checked' && e.line_id === line.id && e.round === round.n)) {
        startStep('config');
        try {
          const check = await this.checkConfig(round.config.provider, round.config);
          room.append({ event: 'round_config_checked', line_id: line.id, round: round.n, thinking: check.thinking, unchecked: check.unchecked || !!round.config.unchecked, name: tierDisplayName(round.config.alias, check.displayName, round.config.name), display_name: check.displayName });
        } catch (error) { await this.abortCreated(room, line, round, round.agentId, `档位核对失败：${error instanceof Error ? error.message : String(error)}`); }
      }
      if (!round.gitPlanned) {
        const [facts, digest] = await Promise.all([collectGitFacts(line.workdir, this.clock()), gitStatusDigest(room.state.projectDir)]);
        room.append({ event: 'round_git_planned', line_id: line.id, round: round.n, facts, main_digest: digest });
      }
    });
    await this.resources.run('resources',()=>this.creating.run(`${room.id}/${line.id}/${round.n}`, async () => {
      if (!await guard()) return;
      if (!round.startedAt) {
        if (round.newSession) {
          if (!round.dispatchProgress?.workspaceReadyAt) startStep('workspace');
          if (!round.workspaceId) {
            // C04 (0.13.2): persist the stable host key and the pre-creation project roots first, so a
            // retry after a lost reply gets the same workspace back and still knows which project it made.
            if (!round.workspaceIntent) { const before = await this.projectCleanup.snapshot(); room.append({ event: 'round_workspace_intended', line_id: line.id, round: round.n, idempotency_key: `${room.id}/${line.id}/r${round.n}`, projects_before: before ? [...before] : null }); }
            if (!await guard()) return;
            const intent = round.workspaceIntent!, title = `${room.state.shortName} · ${line.id} r${round.n}`;
            let workspaceId: string;
            try { workspaceId = await this.adapter.createWorkspace(line.workdir, title, intent.key); }
            catch (error) {
              // The host keeps an interrupted key outcome_unknown for good; adopt the one workspace this intent can have made.
              if (!/workspace_request_outcome_unknown/.test(error instanceof Error ? error.message : String(error))) throw error;
              const matches = (await this.adapter.listWorkspaces()).filter(w => w.title === title && w.cwd && canonicalDirectory(w.cwd) === canonicalDirectory(line.workdir));
              if (matches.length !== 1) throw Error(`工作区创建结果不明：找到 ${matches.length} 个同名候选，请在原生页核对（${error instanceof Error ? error.message : String(error)}）`);
              workspaceId = matches[0].id;
            }
            room.append({ event: 'round_workspace', line_id: line.id, round: round.n, workspace_id: workspaceId, owned: true });
          }
          const before = round.workspaceIntent?.projectsBefore;
          await this.projectCleanup.recordCreated(room, line, round, round.workspaceId!, before ? new Set(before) : null);
          await this.verifyCreatedWorkspace(room, line, round);
          // m1 (0.13.2): a stop that landed while the workspace was being created must not create a session.
          // Checked before guard(), which throws on an aborted round and would skip archiving the workspace.
          if (!round.agentId && round.aborted) {
            if (round.ownedWorkspace && round.workspaceId) { try { await this.adapter.archiveWorkspace(round.workspaceId); room.append({ event: 'line_archived', line_id: line.id, agent_ids: [], workspace_ids: [round.workspaceId] }); await this.projectCleanup.sweep(room); } catch { /* best effort */ } }
            throw Error(`本轮派活已中止：${round.aborted}`);
          }
          if (!await guard()) return;
          if (!round.dispatchProgress?.workspaceReadyAt)
            room.append({ event: 'round_workspace_ready', line_id: line.id, round: round.n });
          startStep('session');
          if (!round.agentId) {
            const create = () => this.adapter.createAgent({ provider: round.config.provider, model: round.config.model, thinking: round.config.thinking, mode: round.config.mode, cwd: line.workdir, title: round.sessionName?.title??`${line.id} · ${line.title} · r${round.n}`, env: {}, idempotencyKey: round.createKey, workspaceId: round.workspaceId!, parent: this.state(room).agentId ?? undefined, labels: { 'discussion-room.room': room.id, 'discussion-room.line': line.id, 'discussion-room.round': String(round.n), 'discussion-room.role': round.role }, fast: round.config.fast, terminal: round.config.terminal });
            let agentId: string;
            try { agentId = await create(); }
            catch (error) {
              if (classifySendError(error instanceof Error ? error.message : String(error)) !== 'outcome_unknown') {
                const reason = error instanceof Error ? error.message : String(error);
                if (/timeout|timed?\s*out|connection|disconnected|Plugin stopped|Plugin process exited/i.test(reason)) throw error;
                room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: null, reason });
                if (round.ownedWorkspace && round.workspaceId) { await this.adapter.archiveWorkspace(round.workspaceId); room.append({ event: 'line_archived', line_id: line.id, agent_ids: [], workspace_ids: [round.workspaceId] }); await this.projectCleanup.sweep(room); }
                this.queueSystem(room, `${line.id} 第 ${round.n} 轮派活中止：${reason}`);
                throw error;
              }
              const agents = [...(await this.adapter.listAgents({fresh:true})).values()].filter(a => a.labels?.['discussion-room.room'] === room.id && a.labels?.['discussion-room.line'] === line.id && a.labels?.['discussion-room.round'] === String(round.n) && !a.archivedAt);
              if (agents.length > 1) throw Error('会话创建不明：本轮有多个候选会话，请主持人核对');
              if (agents.length === 1) {
                if (!agents[0].cwd || canonicalDirectory(agents[0].cwd) !== canonicalDirectory(line.workdir)) throw Error('创建恢复候选会话目录不符');
                agentId = agents[0].id;
                room.append({ event: 'round_creation_recovered', line_id: line.id, round: round.n, create_key: round.createKey, adopted_agent_id: agentId, reason: '旧键 outcome_unknown，按房间/线/轮标签接管' });
              } else {
                const key = `line-create-${randomUUID()}`;
                room.append({ event: 'round_creation_recovered', line_id: line.id, round: round.n, create_key: key, adopted_agent_id: null, reason: '旧键 outcome_unknown 且无候选，换新键' });
                agentId = await create();
              }
            }
            await this.verifyCreatedAgent(room, line, round, agentId);
            if (round.aborted) {
              // F2-I9: the host stopped mid-dispatch — retire the just-created session, never send.
              try { await this.adapter.cancel(agentId); } catch { /* best effort */ }
              if (round.ownedWorkspace && round.workspaceId) { try { await this.adapter.archiveWorkspace(round.workspaceId); room.append({ event: 'line_archived', line_id: line.id, agent_ids: [agentId], workspace_ids: [round.workspaceId] }); await this.projectCleanup.sweep(room); } catch { /* best effort */ } }
              throw Error(`本轮派活已中止：${round.aborted}`);
            }
            room.append({ event: 'round_started', line_id: line.id, round: round.n, agent_id: agentId, epoch: this.adapter.daemonEpoch() });
          } else { if (!await guard()) return; room.append({ event: 'round_started', line_id: line.id, round: round.n, agent_id: round.agentId, epoch: this.adapter.daemonEpoch() }); }
        } else {
          startStep('session');
          if (!round.agentId) throw Error('原会话不存在，请加 --new-session');
          if (!await guard()) return;
          const previous = line.rounds.findLast(r=>r.n<round.n&&r.agentId===round.agentId)!;
          if (previous.workspaceId) room.append({ event: 'round_workspace', line_id: line.id, round: round.n, workspace_id: previous.workspaceId, owned: previous.ownedWorkspace });
          await this.alignReused(room,line,round);
          if (!await guard()) return;
          room.append({ event: 'round_started', line_id: line.id, round: round.n, agent_id: round.agentId, epoch: this.adapter.daemonEpoch() });
        }
      }
      if(round.newSession&&round.startedAt)this.sessionArchiver.replaced(room,line,round);
      if (!round.sent) {
        if (!await guard()) return;
        startStep('send');
        if(!round.newSession)await this.alignReused(room,line,round);
        await this.verifyCreatedWorkspace(room, line, round);
        await this.verifyCreatedAgent(room, line, round, round.agentId!);
        room.assertWritable();
        await this.sends.run(this.state(room).agentId??room.id,async()=>{
          if(this.state(room).paused||round.aborted||round.sent)return;
          // I1 (0.13.2): the host re-checks above awaited the host; stop, done or finishRoom may have
          // landed meanwhile. Re-run the guard right before sending; a stopped round is aborted, not sent.
          if(!await guard())return;
          if(stoppedBeforeSend(room,line,round)){
            room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: round.agentId, reason: STOPPED_UNSENT });
            this.queueSystem(room, `${line.id} 第 ${round.n} 轮派活中止：${STOPPED_UNSENT}`);
            return;
          }
          // Synchronous with the checks above: stop sees this flag and leaves an in-flight send to the cancel path.
          const key=`${room.id}/${line.id}/${round.n}`;this.sendingRounds.add(key);
          try{
            await this.adapter.send(round.agentId!, round.resume?.text ?? round.text, round.resume?.messageId ?? round.messageId);
            room.append({ event: 'round_sent', line_id: line.id, round: round.n });
            // m5 (0.13.2): a stop/done/finishRoom that landed while the send was in flight may have
            // cancelled before the message reached the host; cancel once more now that it has.
            if(stoppedBeforeSend(room,line,round)||line.done||line.finish||room.state.closed||this.state(room).closeIntent){
              try{await this.adapter.cancel(round.agentId!);}
              catch(cause){const message=cause instanceof Error?cause.message:String(cause);if(classifySendError(message)!=='not_found')try{this.queueSystem(room,`${line.id} 第 ${round.n} 轮：停止后任务才送达，补发的取消失败：${message}`);}catch{/* room may be closed */}}
            }
          }finally{this.sendingRounds.delete(key);}
        });
      }
    })).catch(error=>{const reason=error instanceof Error?error.message:String(error);if(!round.aborted&&!room.readOnlyReason&&/不明|unknown|timed?\s*out|timeout|connection|disconnected/i.test(reason)&&round.dispatchUnknown!==reason)room.append({event:'round_dispatch_unknown',line_id:line.id,round:round.n,reason,event_version:1});throw error;});
  }
  private async abortCreated(room: Room, line: ControllerLine, round: ControllerRound, agentId: string | null, reason: string): Promise<never> {
    // I1 (0.13.2): a round the host already stopped (or a closed room) keeps its first abort reason.
    if (round.aborted) {
      // m7 (0.13.2): a session created after the abort was recorded is not in the ledger yet; retire it
      // (cancel + archive) and the round's own workspace, so it is not left orphaned on the host.
      if (agentId && agentId !== round.agentId) {
        const agents: string[] = [], workspaces: string[] = [];
        try { await this.adapter.cancel(agentId); } catch { /* best effort */ }
        try { await this.adapter.archive(agentId); agents.push(agentId); } catch { /* best effort */ }
        if (round.ownedWorkspace && round.workspaceId) try { await this.adapter.archiveWorkspace(round.workspaceId); workspaces.push(round.workspaceId); } catch { /* best effort */ }
        try { if (agents.length || workspaces.length) room.append({ event: 'line_archived', line_id: line.id, agent_ids: agents, workspace_ids: workspaces }); if (workspaces.length) await this.projectCleanup.sweep(room); } catch { /* best effort */ }
      }
      throw Error(`本轮派活已中止：${round.aborted}`);
    }
    room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: agentId, reason });
    this.queueSystem(room, `${line.id} 第 ${round.n} 轮派活中止：${reason}`);
    throw Error(reason);
  }
  private async verifyCreatedWorkspace(room: Room, line: ControllerLine, round: ControllerRound): Promise<void> {
    try {
      const actual = round.workspaceId && await this.adapter.workspaceDirectory(round.workspaceId);
      if (!actual || canonicalDirectory(actual) !== canonicalDirectory(line.workdir)) throw Error('与请求目录不一致');
      // Resolve every directory again; another concurrent creation cannot bypass the reservation.
      this.validateLocation(room, actual, line.id, false);
    } catch (error) { await this.abortCreated(room, line, round, round.agentId, `实际工作区目录复核失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  private async verifyCreatedAgent(room: Room, line: ControllerLine, round: ControllerRound, id: string): Promise<void> {
    try {
      const actual = await this.adapter.agentMetadata(id);
      if (!actual || actual.archivedAt) throw Error('会话不存在或已归档');
      if (!actual.cwd || canonicalDirectory(actual.cwd) !== canonicalDirectory(line.workdir) || actual.workspaceId !== round.workspaceId) throw Error('工作区或目录不一致');
      for (const key of ['provider', 'model', 'mode', 'thinking'] as const) if (actual[key] !== round.config[key]) throw Error(`${key} 与请求不一致`);
      // A reused session keeps its creation-round labels. Record identity remains authoritative.
      const created = round.newSession ? round : [...line.rounds].reverse().find(r => r.n <= round.n && r.newSession && r.agentId === id);
      const labels = { 'discussion-room.room': room.id, 'discussion-room.line': line.id, 'discussion-room.round': String(created?.n ?? round.n), 'discussion-room.role': created?.role ?? round.role };
      for (const [key, value] of Object.entries(labels)) if (actual.labels?.[key] !== value) throw Error(`标签 ${key} 与请求不一致`);
      const check=await this.checkConfig(actual.provider,actual);
      const planned=room.events.find(e=>e.event==='round_planned'&&e.line_id===line.id&&e.round===round.n);
      const receipt:DispatchReceipt={callerChecked:round.receipt?.callerChecked??callerFact(room.events,planned?.event==='round_planned'?planned.command_id:null),...(round.receipt?.remapChain?{remapChain:round.receipt.remapChain}:{}),requested:round.receipt?.requested??{tier:round.requestedTier,model:round.config.model,config:null},effective:{...round.config},actual:{provider:actual.provider,model:actual.model,thinking:actual.thinking,mode:actual.mode,fast:actual.fast??null,fastStatus:actual.fast===undefined?'未知':'已核实',terminal:round.config.terminal,terminalStatus:'未核对',terminalSource:'创建时下发值；'+(round.config.terminalReason??'提供方非 ACP'),verified:'已核实',displayName:check.displayName??actual.model??'模型名称尚未取得'},session:round.newSession?'新会话':'原会话',commandId:planned?.event==='round_planned'?planned.command_id??null:null};
      if(JSON.stringify(round.receipt)!==JSON.stringify(receipt))room.append({event:'round_config_verified',line_id:line.id,round:round.n,receipt});
    } catch (error) { await this.abortCreated(room, line, round, id, `实际会话复核失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  async deliveryNext(room:Room,id:string,n:number,step:'review'|'rework',reason:string,baseSeq:number,requestId:string,tier?:string,model?:string,newSession=false):Promise<LineResult>{
    room.assertWritable();this.requireReady();if(this.state(room).paused)throw Error('房间已暂停');
    const line=controllerLine(this.state(room),id),round=line&&currentRound(line),prior=room.events.find(e=>e.event==='delivery_next_requested'&&e.request_id===requestId);
    if(!line||line.done||!round||round.n!==n||line.rounds.some(r=>r.role==='review')||!round.checks?.length||round.checks.some(c=>!['passed','not-applicable'].includes(c.status)))throw Error('交付核对未通过、已有终验或任务线已变化');
    if(!prior){this.assertBase(room,baseSeq);if(step==='rework'&&!reason.trim())throw Error('请填写返工理由');room.append({event:'delivery_next_requested',line_id:line.id,round:n,step,actor:'host',reason,request_id:requestId});this.queueSystem(room,step==='review'?line.id+' 主持人同意开终验':line.id+' 主持人返工：'+reason);}
    const stage=this.hostStage(room,line.id);
    if(step==='review'){const name=await this.reviewTier(room),config=resolveTier(await this.effectiveRules(room),name,'review');return this.dispatch(room,{title:line.title,tier:name,brief:round.brief,workdir:line.workdir,line:line.id,role:'review',newSession:true,...(stage?{taskStage:stage}:{})},config,requestId);}
    return this.rework(room,line.id,round.brief,newSession,requestId,tier,model,reason,stage);
  }
  /** 0.15: the host acts from a card or the panel without naming a stage; the new round follows the task to its current stage. */
  hostStage(room:Room,lineId:string):string|undefined{
    const c=this.state(room),line=controllerLine(c,lineId);if(!c.tasksRequired||!line)return undefined;
    const inherited=line.rounds.at(-1)?.taskStage??line.taskStage,hit=inherited?findStage(c.tasks,inherited):undefined;
    return hit?.task.status==='active'?hit.task.current??undefined:undefined;
  }
  private async reviewTier(room:Room):Promise<string> {const rules=await this.effectiveRules(room),name=rules.defaultReviewTier??'终验';const tier=rules.tiers.find(t=>t.name===name||t.alias===name);if(!tier)throw Error('默认终验档不存在；可用：'+rules.tiers.map(t=>t.name).join('、'));return tier.name;}
  private async alignReused(room:Room,line:ControllerLine,round:ControllerRound):Promise<void>{
    const id=round.agentId!;const actual=await this.adapter.agentMetadata(id);if(!actual||actual.archivedAt)throw Error('原会话已归档，请重新开始');
    if(actual.status==='running'||actual.pendingPermissions.length||round.processes.length||round.processError)throw Error('原会话正在运行或未核对残留，请先停止');
    const changed=(['model','thinking','mode'] as const).some(k=>actual[k]!==round.config[k]);
    if(changed){if(!this.adapter.isLive(id))throw Error('原会话已关闭，不能调整配置');await this.adapter.applyConfig(id,round.config);}
    if(round.config.provider==='codex'&&actual.fast!==round.config.fast){if(!this.adapter.setFast)throw Error('快速档功能尚未核实，不能发送');await this.adapter.setFast(id,round.config.fast);const confirmed=await this.adapter.agentMetadata(id);if(confirmed?.fast!==round.config.fast)throw Error('快速档调整未核实，不能发送');}
  }
  async rework(room:Room,id:string,brief:string,newSession:boolean,commandId?:string,tier?:string,model?:string,note='',taskStage?:string,overrides:Pick<DispatchInput,'model'|'thinking'|'fast'>={}):Promise<LineResult>{
    room.assertWritable();const line=controllerLine(this.state(room),id),latest=line&&currentRound(line),r=line?.rounds.findLast(r=>r.role==='implementation');
    if(!line||line.done||!r||!latest)throw Error('任务线不存在或已完成');
    // F2-I4: a round aborted before its session exists stays reworkable; it just starts fresh.
    if(!r.agentId)newSession=true;
    const agents=await this.adapter.listAgents({fresh:true});
    // 0.14.3 (R01): same rule as done() — a session absent from the snapshot with no end record is
    // possibly running, not "gone therefore idle". The latest round is also re-checked inside
    // dispatch's planner section with a fresh listing. r1 (RV02): that doubt applies to the current
    // round only — a replaced round was verified not running before the newer round could be
    // planned, so an absent historical session means gone (0.14.2 semantics), not a permanent block.
    if(lineHasUnsettledExecution(line,agents))throw Error('原会话正在运行、等批准或有残留，请先停止');
    if(!newSession&&(r.idleSince&&Date.now()-Date.parse(r.idleSince)>this.state(room).rules.policies.reworkIdleMs||(await this.adapter.contextUsage(r.agentId!)??0)>this.state(room).rules.policies.reworkTokens))throw Error('原会话空闲或上下文超过阈值，请加 --new-session');
    this.roomErrors.delete(room.id);
    return this.dispatch(room,{title:line.title,tier:tier||r.requestedTier,model:model||undefined,workdir:line.workdir,brief:brief||r.brief,line:line.id,role:'implementation',newSession,...overrides,...(r.agentId?{reuseAgentId:r.agentId}:{}),note,...(taskStage?{taskStage}:{})},undefined,commandId);
  }
  async review(room:Room,id:string,brief:string,tier:string|undefined=undefined,commandId?:string,taskStage?:string,overrides:Pick<DispatchInput,'model'|'thinking'|'fast'>={}):Promise<LineResult>{
    const line=controllerLine(this.state(room),id),r=line&&currentRound(line);if(!line||line.done||!r?.agentId)throw Error('任务线不存在或已完成');
    return this.dispatch(room,{title:line.title,tier:tier??await this.reviewTier(room),workdir:line.workdir,brief:brief||r.brief,line:line.id,role:'review',newSession:true,...overrides,...(taskStage?{taskStage}:{})},undefined,commandId);
  }
  private approvalFingerprint(room:Room,input:DispatchInput,config:TierRule):string {
    return sha256(JSON.stringify({brief:fs.readFileSync(input.brief,'utf8'),tier:input.tier,provider:config.provider,model:config.model,thinking:config.thinking,mode:config.mode,fast:config.fast,terminal:config.terminal,independent:config.independent,revision:this.state(room).executionPlan?.revision??0}));
  }
  private async approvalValid(room:Room,id:string,round?:ControllerRound,line?:ControllerLine):Promise<boolean>{
    const p=this.state(room).pending.find(p=>p.id===id);if(!p||p.decision!==true)return false;
    const current=applyTierOverrides(resolveTier(await this.effectiveRules(room),p.input.tier,p.input.role??'implementation'),p.input);
    if(room.state.closed||this.state(room).closeIntent)return false;
    if(p.approvalFingerprint===this.approvalFingerprint(room,p.input,current))return true;
    if(round&&!round.sent&&!round.aborted&&line)room.append({event:'round_aborted',line_id:line.id,round:round.n,agent_id:round.agentId,reason:'同意后内容改了，请重新确认'});
    room.append({event:'dispatch_approval_invalidated',pending_id:id,reason:'内容已改',input:{...p.input,...(line?{line:line.id}:{})},config:current});
    this.queueSystem(room,'派活「'+p.input.title+'」同意后内容改了，请重新确认');return false;
  }
  private decidedResult(room: Room, id: string, approved: boolean): LineResult {
    const p = this.state(room).pending.find(p => p.id === id)!;
    const line = p.lineId ? controllerLine(this.state(room), p.lineId) : undefined;
    const decision = room.events.findLast(e => e.event === 'dispatch_decided' && e.pending_id === id);
    // B11/m10: the device renders the time, never the server's timezone.
    const decidedAt = decision?.ts ?? null;
    const winner = p.decision === true ? '同意' : '不派';
    if (p.decision !== approved) return { ok: false, line: p.lineId ?? null, agentId: line ? currentRound(line)?.agentId ?? null : null, status: 'already_decided', approved: p.decision!, reason: p.reason ?? '', decidedAt, error: `这条已在另一端${winner}，${approved ? '同意' : '不派'}没有生效` };
    return { ok: true, line: p.lineId ?? null, agentId: line ? currentRound(line)?.agentId ?? null : null, status: 'already_processed', approved: p.decision!, reason: p.reason ?? '', decidedAt, note: `另一端已${winner}`, duplicate: true };
  }
  async decide(room: Room, id: string, approved: boolean, reason: string, baseSeq = room.state.lastSeq, requestId?: string): Promise<LineResult> {
    const previous=this.state(room).pending.find(p=>p.id===id);
    if(previous&&previous.decision!==null)return this.decidedResult(room,id,approved);
    let fresh=false;
    const pending = await this.planner.run('plans', async () => {
      this.requireReady();room.assertWritable();if(approved&&this.state(room).paused)throw Error('房间已暂停');
      const pending = this.state(room).pending.find(p => p.id === id);
      if (!pending) throw Error('派活申请不存在');
      if(pending.decision!==null)return pending;
      const created=room.events.findLast(e=>(e.event==='dispatch_pending'||e.event==='dispatch_approval_invalidated')&&e.pending_id===id);
      if(!created||created.seq>baseSeq)throw Error('房间已变化，请刷新申请后再提交');
      room.append({ event: 'dispatch_decided', pending_id: id, approved, reason, request_id: requestId ?? `approved-${id}` });
      if(approved)room.append({event:'dispatch_approval_pinned',pending_id:id,fingerprint:this.approvalFingerprint(room,pending.input,pending.config)});
      fresh=true;
      this.queueSystem(room, `派活「${pending.input.title}」${approved ? '已同意' : '不派'}${reason ? `：${reason}` : ''}`);
      return pending;
    });
    const decision=room.events.findLast(e=>e.event==='dispatch_decided'&&e.pending_id===id);
    if(!fresh||decision?.request_id!==(requestId??`approved-${id}`))return this.decidedResult(room,id,approved);
    return pending.decision ? this.dispatch(room, pending.input, pending.config, requestId ?? `approved-${id}`,id) : { ok: true, line: null, agentId: null, status: 'rejected' };
  }
  async decideBatch(room:Room,batchId:string,requestId:string){
    const entries=this.state(room).pending.filter(p=>(p.batchId??p.id)===batchId);if(!entries.length)throw Error('派活批次不存在');
    const results:ControllerCommandResult[]=[];
    for(const pending of entries){try{results.push(await this.decide(room,pending.id,true,'全部派出',room.state.lastSeq,`batch-${sha256(requestId+pending.id).slice(0,40)}`));}catch(error){results.push({ok:false,line:pending.lineId??null,agentId:null,status:'unconfirmed',pendingId:pending.id,error:error instanceof Error?error.message:String(error)});}}
    const failed=results.filter(r=>r.ok===false);
    if(failed.length&&failed.every(r=>r.status==='already_decided'))return {ok:false,status:'already_decided',error:failed[0].error,results};
    return {ok:results.every(r=>r.ok),status:results.every(r=>r.ok)?'approved':'partial',results};
  }
  async retryPending(room:Room,id:string):Promise<LineResult>{
    const pending=this.state(room).pending.find(p=>p.id===id),decision=room.events.findLast(e=>e.event==='dispatch_decided'&&e.pending_id===id);
    if(pending?.decision!==true)throw Error('申请尚未同意');return this.dispatch(room,pending.input,pending.config,decision?.request_id??`approved-${id}`,id);
  }
  async retryDispatch(room:Room,id:string):Promise<LineResult>{
    this.requireReady();room.assertWritable();const line=controllerLine(this.state(room),id),round=line&&currentRound(line);
    if(!line||!round||line.done)throw Error('任务线不存在或已完成');
    if(round.sent)return {ok:true,line:line.id,agentId:round.agentId,status:'already_processed',duplicate:true};
    if(!round.dispatchUnknown)throw Error('本轮没有派出结果未知状态');
    this.kickRound(room,line,round);return {ok:true,line:line.id,agentId:round.agentId,status:'dispatching'};
  }
  async captureOwnership(room: Room, line: ControllerLine, round: ControllerRound): Promise<void> {
    room.assertWritable();
    if (!round.agentId) return;
    const ownership = await this.adapter.captureProcesses(round.agentId, line.workdir, round.ownership);
    if (room.state.closed || line.done || currentRound(line) !== round) return;
    const stable = (value: typeof ownership) => JSON.stringify([value.roots, value.children].map(items => items.map(p => [p.pid, p.created_at, p.command_hash]).sort((a, b) => Number(a[0]) - Number(b[0]))));
    if (!round.ownership || stable(ownership) !== stable(round.ownership)) room.append({ event: 'process_ownership', line_id: line.id, round: round.n, ...ownership });
  }
  async stop(room: Room, id: string, commandId?: string): Promise<LineResult> {
    room.assertWritable();
    this.requireReady();
    id = controllerLine(this.state(room), id)?.id ?? id;
    return this.stopping.run(`${room.id}:${id}`, async () => {
      const line = controllerLine(this.state(room), id), round = line && currentRound(line);
      if (!line || line.done || !round) throw Error('任务线不存在或已完成');
      if (!round.agentId) {
        // F2-I9: stopping a still-dispatching round must cancel it, not throw '未建会话'.
        if (round.aborted || round.sent) return { ok: true, line: line.id, agentId: round.agentId, status: round.phase, duplicate: true };
        await this.planner.run('plans', async () => {
          if (round.agentId || round.aborted || round.sent) return;
          room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: null, reason: '主持人停止' });
          this.queueSystem(room, `${line.id} 第 ${round.n} 轮派活中止：主持人停止`);
        });
        if (!round.agentId) return { ok: true, line: line.id, agentId: null, status: round.phase, reason: '派出中已停止' };
        // Creation can finish while waiting for the planner. Continue through the
        // existing cancel/process checks instead of reporting an unperformed stop.
      }
      if (!round.sent && !round.aborted && !round.resume && !round.dispatchUnknown) {
        // I1 (0.13.2): the session exists but the task has not gone out. m8: an unknown send outcome may
        // have reached the host, so it is not "never sent" and takes the normal cancel path. Record the abort exactly as for
        // the earlier dispatch stages, so dispatchInFlight, done and finishRoom all see "aborted, never sent".
        // No lock is added: the send path marks sendingRounds synchronously with its own checks, so an
        // abort is written only when no send can still start or be in flight.
        await this.planner.run('plans', async () => {
          if (round.sent || round.aborted || this.sendingRounds.has(`${room.id}/${line.id}/${round.n}`)) return;
          room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: round.agentId, reason: STOPPED_UNSENT });
          this.queueSystem(room, `${line.id} 第 ${round.n} 轮派活中止：${STOPPED_UNSENT}`);
        });
      }
      await this.planner.run('plans', async () => {
        if (!commandId || !room.events.some(e => e.event === 'stop_requested' && e.command_id === commandId)) room.append({ event: 'stop_requested', line_id: line.id, round: round.n, ...(commandId ? { command_id: commandId } : {}) });
      });
      if (round.aborted && !round.sent && !round.resume && !round.ownership && !round.dispatchUnknown) {
        // I2 (0.13.2): this round's task was never sent (no resume, no recorded process ownership).
        // A session that never received a message has started no task processes, and the host has
        // no provider tree to verify for it, so the process check is skipped: cancel, then record
        // "no residual processes" with no error.
        try { await this.adapter.cancel(round.agentId); }
        catch (cause) { const message = cause instanceof Error ? cause.message : String(cause); if (classifySendError(message) !== 'not_found') { room.append({ event: 'processes_found', line_id: line.id, round: round.n, processes: round.processes, error: `取消失败：${message}` }); throw Error(`取消失败：${message}`); } }
        room.append({ event: 'processes_found', line_id: line.id, round: round.n, processes: [] });
        return { ok: true, line: line.id, agentId: round.agentId, status: round.phase, residualCount: 0, reason: '已停止（任务未发出，无需核对进程）' };
      }
      let error: string | undefined;
      try { await this.captureOwnership(room, line, round); } catch (cause) { error = `进程归属未核对：${cause instanceof Error ? cause.message : String(cause)}`; }
      try { await this.adapter.cancel(round.agentId); }
      catch (cause) { const message = cause instanceof Error ? cause.message : String(cause); if (classifySendError(message) !== 'not_found') { room.append({ event: 'processes_found', line_id: line.id, round: round.n, processes: round.processes, error: `取消失败：${message}` }); throw Error(`取消失败：${message}`); } }
      await this.adapter.waitAfterCancel();
      try { await this.captureOwnership(room, line, round); error = undefined; } catch (cause) { error = `进程归属未核对：${cause instanceof Error ? cause.message : String(cause)}`; }
      let processes = round.processes;
      if (round.ownership) try { processes = await this.adapter.residualProcesses(round.ownership); } catch (cause) { error = `残留进程未核对：${cause instanceof Error ? cause.message : String(cause)}`; }
      room.append({ event: 'processes_found', line_id: line.id, round: round.n, processes, ...(error ? { error } : {}) });
      return { ok: true, line: line.id, agentId: round.agentId, status: round.phase, residualCount: processes.length, reason: error ?? (processes.length ? `已取消，有 ${processes.length} 个进程待确认` : '已停止') };
    });
  }
  async killProcesses(room: Room, id: string, pids: number[], requestId?: string): Promise<{ killed: number[]; exited: number[]; failed: { pid: number; reason: string }[] }> {
    room.assertWritable();
    id = controllerLine(this.state(room), id)?.id ?? id;
    return this.stopping.run(`${room.id}:${id}`, async () => {
      const line = controllerLine(this.state(room), id), round = line && currentRound(line);
      if (!round || !['canceled', 'stopped'].includes(round.phase)) throw Error('请先停止回合并列出残留进程');
      const identities = [...new Set(pids)].map(pid => { const found = round.processes.find(p => p.pid === pid); if (!found) throw Error(`PID ${pid} 未列出，拒绝结束`); return found; });
      const killed: number[] = [], exited: number[] = [], failed: { pid: number; reason: string }[] = [];
      for (const identity of identities) try { const result = await this.adapter.killProcess(identity); (result.status === 'killed' ? killed : exited).push(identity.pid); } catch (cause) { failed.push({ pid: identity.pid, reason: `结束前复核失败：${cause instanceof Error ? cause.message : String(cause)}` }); }
      room.append({ event: 'processes_killed', line_id: line!.id, round: round.n, pids: killed, exited, failed, request_id: requestId ?? null });
      return { killed, exited, failed };
    });
  }
  async abandonRound(room: Room, id: string, reason: string, commandId?: string): Promise<LineResult> {
    room.assertWritable();
    this.requireReady();
    const line = controllerLine(this.state(room), id);
    if (!line || line.done || !currentRound(line)) throw Error('任务线不存在或已完成');
    // F2-I9: take the round's creation lock so abandon serializes with an in-flight dispatch.
    // C01 (0.13.2): inside `creating` only the abort is recorded. Archiving takes `resources`,
    // which ranks above `creating` (see LOCK ORDER), so it runs after the lock is released.
    const round = await this.creating.run(`${room.id}/${line.id}/${currentRound(line)!.n}`, async () => {
      const round = currentRound(line)!;
      if (round.agentId && !round.aborted) await this.stop(room, line.id);
      if (round.processes.length || round.processError) throw Error('请先处理残留进程或明确确认无残留');
      if (!round.aborted) room.append({ event: 'round_aborted', line_id: line.id, round: round.n, agent_id: round.agentId, reason, ...(commandId ? {command_id: commandId} : {}) });
      return round;
    });
    await this.archiveLine(room, line);
    this.queueSystem(room, `${line.id} 第 ${round.n} 轮已放弃${reason ? `：${reason}` : ''}`);
    this.roomErrors.delete(room.id);
    return { ok: true, line: line.id, agentId: round.agentId, status: 'error' };
  }
  async confirmProcessesClear(room: Room, id: string, acknowledged: boolean, requestId?: string): Promise<void> {
    this.requireReady();
    const line = controllerLine(this.state(room), id), round = line && currentRound(line);
    if (!acknowledged) throw Error('请明确确认：已自行检查、无残留');
    if (!round || line!.done || !['canceled', 'stopped'].includes(round.phase)) throw Error('请先停止回合再确认无残留');
    const agent = round.agentId && (await this.adapter.listAgents({fresh:true})).get(round.agentId);
    if (agent && (agent.rawStatus ?? agent.status) === 'running' || agent && agent.pendingPermissions.length) throw Error('会话仍在运行，请先停止回合');
    // 0.14.3 (R01): the listing above awaited the host; a resume or a newer round may have landed
    // meanwhile. Re-check the current round identity inside the planner section — the ledger event
    // itself would otherwise fail its own invariant on a resumed round.
    await this.planner.run('plans', async () => {
      if (line!.done || currentRound(line!) !== round || !['canceled', 'stopped'].includes(round.phase)) throw Error('任务线已变化，请重新确认无残留');
      room.append({ event: 'processes_confirmed_clear', line_id: line!.id, round: round.n, reason: '主持人确认：已自行检查、无残留', request_id: requestId ?? null });
    });
    this.roomErrors.delete(room.id);
  }
  async done(room: Room, id: string, options: { commit?: string; note?: string; archive?: boolean } = {}, commandId?: string): Promise<LineResult> {
    room.assertWritable();
    const line = controllerLine(this.state(room), id);
    if (!line) throw Error('任务线不存在');
    const latest = currentRound(line);
    if (line.done) return { ok: true, line: line.id, agentId: latest?.agentId ?? null, status: 'done' };
    // 0.14.3 (R01): the ledger is projected in place, so this snapshot can predate a round that was
    // dispatched while listAgents was in flight. Fingerprint the lifecycle before the await and
    // re-verify it inside the planner section below; and a session missing from the snapshot with no
    // ended/aborted/archived record is possibly running — never "absent therefore idle". r1 (RV02):
    // that doubt covers the current round only — a replaced round was verified not running before
    // the newer round could be planned, so an absent historical session means gone.
    const lifecycle = () => { const r = currentRound(line); return `${line.rounds.length}|${r?.n ?? ''}|${r?.agentId ?? ''}|${r?.sent ?? ''}|${r?.startedAt ?? ''}|${r?.endedAt ?? ''}|${r?.idleSince ?? ''}|${r?.aborted ?? ''}`; };
    const before = lifecycle();
    const agents = await this.adapter.listAgents({fresh:true});
    if (lineHasUnsettledExecution(line,agents)) throw Error('任务线还在运行或有残留进程，请先停止并核对');
    // C02 (0.13.2): the check and the finish request share the planner lock with dispatch planning.
    await this.planner.run('plans', async () => {
      if (line.done || line.finish) return;
      if (lifecycle() !== before) throw Error('任务线刚有变化（新一轮或刚送出），请重新确认后再完成');
      if (dispatchInFlight(currentRound(line))) throw Error('派出还在进行，请先停止或放弃本轮');
      const prefs=this.sessionPrefs();
      room.append({ event: 'line_finish_requested', line_id: line.id, commit: options.commit ?? null, note: options.note ?? '', archive: options.archive ?? (prefs.error ? false : prefs.values.archive.implementation), ...(commandId ? { command_id: commandId } : {}) });
    });
    await this.finishLine(room, line);
    return { ok: true, line: line.id, agentId: latest?.agentId ?? null, status: 'done' };
  }
  async finishLine(room: Room, line: ControllerLine): Promise<void> {
    return this.finishing.run(room.id+':'+line.id,async()=>{
      room.assertWritable();if(line.done)return;
      this.sessionArchiver.implementation(room,line,!!line.finish?.archive);
      room.append({ event: 'line_done', line_id: line.id });
      await this.sessionArchiver.run(room);
    });
  }
  async archiveCompletedLine(room: Room, id: string): Promise<void> {
    // R02: a manual archive is an explicit host action. Unreadable settings must fail it instead of
    // returning success for a no-op; otherwise the success receipt is replayed on retry and the line
    // is never archived. Only this explicit entry throws — done/finish keep their normal close path.
    const prefs=readSessionPreferencesForRuntime();
    if(prefs.error)throw Error(`${prefs.error}归档暂停中，修好设置后再重试。`);
    this.requireReady(); const line=controllerLine(this.state(room),id);
    if (!line?.done || room.state.closed) throw Error('只能归档已完成的任务线');
    await this.archiveLine(room,line);
  }
  private async archiveLine(room:Room,line:ControllerLine):Promise<void>{this.sessionArchiver.implementation(room,line,true);await this.sessionArchiver.run(room);}
  async finishRoom(room: Room, archive: boolean, requestId?: string): Promise<void> {
    room.assertWritable();
    this.requireReady();
    await this.closing.run(room.id, async () => {
      room.assertWritable();
      if (room.state.closed) return;
      const c = this.state(room);
      if (!c.closeIntent) room.append({ event: 'controller_close_requested', archive, request_id: requestId ?? null });
      for (const line of c.lines) {
        if (!line.done && (isActiveRound(currentRound(line)) || dispatchInFlight(currentRound(line)))) await this.stop(room, line.id);
        if (line.rounds.some(r => r.processes.length || r.processError)) throw Error('回合已取消，仍有残留或未核对的进程，请在任务线里处理后继续结束房间');
        const prefs=this.sessionPrefs();if (!line.done) await this.done(room, line.id, { archive: prefs.error ? false : prefs.values.archive.implementation });
        else await this.archiveLine(room, line);
      }
      const id = c.agentId ?? c.plan?.agentId;
      if (id) {
        try { await this.adapter.cancel(id); } catch (error) { if (classifySendError(error instanceof Error ? error.message : String(error)) !== 'not_found') throw error; }
        this.sessionArchiver.controller(room,c.closeIntent!.archive);
      }
      room.append({ event: 'room_closed', outcome: 'finished', request_id: requestId ?? null });
      await this.sessionArchiver.run(room);
    });
  }
  queueHost(room: Room, text: string, requestId?: string): ControllerNotice {
    if (!text.trim()) throw Error('请输入消息');
    const id = `host-${randomUUID()}`;
    room.append({ event: 'notice_queued', notice_id: id, message_id: `dr-${room.id}-${id}`, line_id: null, round: null, kind: 'host', text, request_id: requestId ?? null });
    return this.state(room).notices.at(-1)!;
  }
  private assertNoticeCurrent(room:Room,id:string|null,members:string[]):void{
    const c=this.state(room);
    if(room.state.closed||c.closeIntent)throw new NoticePreparationChanged('房间已结束或正在关闭');
    if(c.paused)throw new NoticePreparationChanged('房间已暂停');
    if(!id||c.agentId!==id||c.archived||this.binding.has(room.id))throw new NoticePreparationChanged('总控绑定已变化');
    if(members.some(id=>c.notices.find(n=>n.id===id)?.status!=='queued'))throw new NoticePreparationChanged('消息已撤销或状态已变化，重建批次');
  }
  async prepareNotice(room: Room, notice: ControllerNotice): Promise<NonNullable<ControllerNotice['prepared']>> {
    const c = this.state(room);
    const id=c.agentId,introVersion=c.introVersion,rulesSeq=c.rulesSeq;
    this.assertNoticeCurrent(room,id,[notice.id]);
    if (!c.agentId || c.archived) throw Error('总控会话已被归档，请换一个总控');
    if (notice.prepared?.agentId === c.agentId) return notice.prepared;
    const intro = c.introGiven < c.introVersion ? (await this.introduction(room)) + '\n\n' : '';
    this.assertNoticeCurrent(room,id,[notice.id]);
    if(c.introVersion!==introVersion||c.rulesSeq!==rulesSeq)throw new NoticePreparationChanged('开场说明已变化，重建批次');
    const changes = !intro && c.rulesGiven < c.rulesSeq ? `规则表有变化：${c.ruleChanges.filter(r => r.seq > c.rulesGiven).flatMap(r => r.changes).join('；')}\n\n` : '';
    const text = intro + changes + notice.text;
    room.append({ event: 'notice_prepared', notice_id: notice.id, agent_id: c.agentId, text: notificationEnvelope(room.id,[notice],needsJudgement([notice])?withJudgement(text):text), intro_version: c.introVersion, rules_seq: c.rulesSeq });
    return notice.prepared!;
  }
  private async prepareBatch(room:Room,notice:ControllerNotice,beforePrepare?:()=>Promise<()=>void>):Promise<NonNullable<ControllerNotice['prepared']>>{
    this.assertNoticeCurrent(room,this.state(room).agentId,notice.prepared?.memberIds??[notice.id]);
    if(notice.prepared?.agentId!==this.state(room).agentId&&notice.prepared?.memberIds&&!notice.attempted)room.append({event:'notice_unprepared',notice_id:notice.id,member_ids:notice.prepared.memberIds,event_version:1});
    if(notice.prepared)return notice.prepared;
    const c=this.state(room),members=c.notices.filter(n=>n.status==='queued'&&!n.prepared);
    const id=c.agentId,introVersion=c.introVersion,rulesSeq=c.rulesSeq;
    if(!c.agentId||!members.length)throw Error('总控或待送批次不存在');
    const intro=c.introGiven<c.introVersion?(await this.introduction(room))+'\n\n':'';
    const finalCheck=beforePrepare?await beforePrepare():undefined;
    this.assertNoticeCurrent(room,id,members.map(n=>n.id));finalCheck?.();
    if(c.introVersion!==introVersion||c.rulesSeq!==rulesSeq)throw new NoticePreparationChanged('开场说明已变化，重建批次');
    const changes=!intro&&c.rulesGiven<c.rulesSeq?`规则表有变化：${c.ruleChanges.filter(r=>r.seq>c.rulesGiven).flatMap(r=>r.changes).join('；')}\n\n`:'';
    // O05: the closing judgement line is a delivery note — strip any old copy, then add exactly one per result batch.
    const body=intro+changes+members.map(n=>withoutJudgement(n.text)).join('\n\n---\n\n');
    const text=notificationEnvelope(room.id,members,needsJudgement(members)?withJudgement(body):body);
    room.append({event:'notice_prepared',notice_id:notice.id,agent_id:c.agentId,text,intro_version:c.introVersion,rules_seq:c.rulesSeq,member_ids:members.map(n=>n.id),batch_message_id:notice.attempted?`dr-batch-${randomUUID()}`:notice.messageId,event_version:1});
    return notice.prepared!;
  }
  async deliver(room:Room,options:{restart?:boolean;force?:boolean;acknowledged?:boolean;pendingCount?:number;requestId?:string;agents?:Map<string,AgentBrief>}={}):Promise<{sent:boolean;reason?:string}>{
    room.assertWritable();const id=this.state(room).agentId;
    if(!id)return {sent:false,reason:'尚未绑定总控'};
    return this.sends.run(id,async()=>{
      room.assertWritable();if(this.state(room).paused)return {sent:false,reason:'房间已暂停'};if(this.binding.has(room.id))return {sent:false,reason:'总控绑定正在变化'};
      this.delivering.add(room.id);
      try{
        if(options.restart){
          const c=this.state(room),requestId=options.requestId!,completed=room.events.find(e=>e.event==='controller_restart_completed'&&e.request_id===requestId);if(completed?.event==='controller_restart_completed')return {sent:completed.sent};if(c.notices.some(n=>n.status==='unknown'))throw Error('先处理送达不明，重启不会重发已送达的回报');
          const meta=await this.adapter.agentMetadata(id);if(!meta||meta.archivedAt)throw Error('总控已归档或不存在，请换总控');if(!options.acknowledged||options.pendingCount!==meta.pendingPermissions.length)throw Error('请确认重启警告及当前待批准数');
          let intent=room.events.find(e=>e.event==='controller_restart_requested'&&e.request_id===requestId);if(intent?.event==='controller_restart_requested'&&intent.agent_id!==id)throw Error('总控已变化，不能重用旧重启请求');
          if(!intent){room.append({event:'controller_restart_requested',agent_id:id,turn_id:meta.activeTurnId??null,request_id:requestId});intent=room.events.at(-1);}
          if(!room.events.some(e=>e.event==='controller_restart_canceled'&&e.request_id===requestId)){
            if(intent?.event==='controller_restart_requested'&&intent.turn_id&&meta.activeTurnId&&intent.turn_id!==meta.activeTurnId)throw Error('总控已有另一轮活动，请重新核对重启请求');
            if(meta.activeTurnId||meta.status==='running'||meta.pendingPermissions.length)await this.adapter.cancel(id);
            const actual=await this.adapter.agentMetadata(id);if(!actual||actual.activeTurnId||actual.status==='running'||actual.pendingPermissions.length)throw Error('总控中断尚未核实，回报仍排队');
            room.append({event:'controller_restart_canceled',request_id:requestId});
          }
          options.pendingCount=0;
        }
        this.withdrawStaleStageNotices(room);
        const c=this.state(room);let notice=c.notices.find(n=>n.status==='queued');
        if(c.agentId!==id||c.archived||room.state.closed)return {sent:false,reason:'总控已更换或归档'};
        if(c.notices.some(n=>n.status==='unknown'))return {sent:false,reason:'送达不明，等待主持人确认'};
        // C08 (0.13.2): the engine passes the snapshot its tick already took, so the idle gate keeps
        // observing without another full session listing. Nothing queued and no snapshot: return
        // before paging through the host's session list. The send itself re-reads the target below.
        if(!notice&&!options.restart&&!options.agents)return {sent:false,reason:'没有待送消息'};
        const first=(options.restart||!options.agents?await this.adapter.listAgents({fresh:true}):options.agents).get(id);
        const bootstrap=!!notice&&notice.kind==='host'&&c.turns.length===0&&!c.notices.some(n=>n.status==='delivered');
        // 0.18 presets: r1 observed activity must not be bypassed by an older first-send idle snapshot.
        const eligible=!!first&&!first.archivedAt&&!first.pendingPermissions.length&&!(first.pendingWork??0)&&!(first.activeTurnId)&&
          (this.adapter.canSend(id)||bootstrap&&!this.adapter.isLive(id)&&(first.rawStatus??first.status)==='idle');
        const ready=this.deliveryGate.observe(id,eligible,this.clock());
        if(!notice){if(options.restart)room.append({event:'controller_restart_completed',request_id:options.requestId!,sent:false});return {sent:false,reason:'没有待送消息'};}
        if(!options.force&&(!eligible||!ready))return {sent:false,reason:'总控尚未连续确认空闲 2 秒，或有待批准请求'};
        if(!options.force&&!this.deliveryGate.cooldown(c.lastAutomaticSend,this.clock()))return {sent:false,reason:'两次自动发送间隔至少 30 秒'};

        const current=(await this.adapter.listAgents({fresh:true})).get(id),count=current?.pendingPermissions.length??0;
        if(!current||current.archivedAt){this.deliveryGate.reset(id);return {sent:false,reason:'总控会话已归档'};}
        if(options.restart&&(current.activeTurnId||current.status==='running'||current.pendingWork||count))throw Error('中断后总控已有新活动，请重新核对；回报仍排队');
        if(options.force){
          if(!options.acknowledged||options.pendingCount!==count)throw Error('请确认会打断总控，并连带取消 '+count+' 个待批准请求');
        }else if(count||current.pendingWork||current.activeTurnId||!(this.adapter.canSend(id)||bootstrap&&!this.adapter.isLive(id)&&(current.rawStatus??current.status)==='idle')){
          this.deliveryGate.reset(id);return {sent:false,reason:'总控状态已变化，继续排队'};
        }
        this.withdrawStaleStageNotices(room);notice=c.notices.find(n=>n.status==='queued');
        if(!notice)return {sent:false,reason:'没有待送消息'};
        // 0.18 presets: r1 refresh eligibility after preparation; the returned check is synchronous up to send.
        const checkSend=async()=>{
          const current=(await this.adapter.listAgents({fresh:true})).get(id);
          return ()=>{
            this.assertNoticeCurrent(room,id,[notice!.id]);
            const count=current?.pendingPermissions.length??0;
            if(!current||current.archivedAt)throw new NoticePreparationChanged('总控会话已归档');
            if(options.restart&&(current.activeTurnId||current.status==='running'||current.pendingWork||count))throw new NoticePreparationChanged('中断后总控已有新活动，回报仍排队');
            if(options.force){if(!options.acknowledged||options.pendingCount!==count)throw new NoticePreparationChanged('待批准数已变化，请重新确认');}
            else if(count||current.pendingWork||current.activeTurnId||current.status==='running'||!(this.adapter.canSend(id)||bootstrap&&!this.adapter.isLive(id)&&(current.rawStatus??current.status)==='idle'))throw new NoticePreparationChanged('总控状态已变化，继续排队');
          };
        };
        const prepared=await this.prepareBatch(room,notice,checkSend),members=prepared.memberIds??[notice.id];
        if(prepared.agentId!==id)return {sent:false,reason:'原批次目标与当前总控不一致，请处理原送达结果'};
        const finalCheck=await checkSend();
        this.withdrawStaleStageNotices(room);
        this.assertNoticeCurrent(room,id,members);finalCheck();
        if(notice.prepared!==prepared)throw new NoticePreparationChanged('批次已变化，重新准备');
        room.append({event:'notice_sending',notice_id:notice.id,member_ids:members,event_version:1});
        this.deliveryGate.reset(id);
        try{room.assertWritable();await this.adapter.send(id,prepared.text,prepared.messageId??notice.messageId);}
        catch(error){const reason=error instanceof Error?error.message:String(error);room.append({event:'notice_unknown',notice_id:notice.id,member_ids:members,error:classifySendError(reason)==='key_conflict'?'程序错误：'+reason:reason});return {sent:false,reason};}
        room.append({event:'notice_delivered',notice_id:notice.id,agent_id:id,member_ids:members,automatic:!options.force,sent_at:this.clock(),request_id:options.requestId??null});
        if(options.restart)room.append({event:'controller_restart_completed',request_id:options.requestId!,sent:true});
        return {sent:true};
      }catch(error){
        if(!(error instanceof NoticePreparationChanged))throw error;
        this.deliveryGate.reset(id);
        if(!room.state.closed&&!this.state(room).closeIntent)for(const n of this.state(room).notices){if(n.prepared&&!n.attempted)room.append({event:'notice_unprepared',notice_id:n.id,member_ids:n.prepared.memberIds??[n.id],event_version:1});}
        return {sent:false,reason:error.message};
      }finally{this.delivering.delete(room.id);}
    });
  }
  decideNotice(room:Room,id:string,decision:'delivered'|'retry',requestId?:string):void{
    const n=this.state(room).notices.find(n=>n.id===id);
    if(!n||n.status!=='unknown')throw Error('这条通知没有送达不明状态');
    room.append({event:'notice_decided',notice_id:id,decision,member_ids:n.prepared?.memberIds??[id],request_id:requestId??null});
    this.deliveryGate.reset(this.state(room).agentId??undefined);
  }
  notifyRound(room: Room, line: ControllerLine, round: ControllerRound, kind: 'result' | 'interrupted' = 'result',sourceSeq?:number): void {
    const source=sourceSeq===undefined?[...room.events].reverse().find(e=>e.event===(kind==='result'?'round_checked':'round_interrupted')&&'line_id' in e&&e.line_id===line.id&&'round' in e&&e.round===round.n):room.events.find(e=>e.seq===sourceSeq);
    const c = this.state(room), legacyId = `${line.id}-r${round.n}-${kind}`,id=source?`${legacyId}-s${source.seq}`:legacyId;
    const legacy=room.events.find(e=>e.event==='notice_queued'&&e.notice_id===legacyId);
    if(legacy&&source&&legacy.seq>source.seq)return;
    if (c.notices.some(n => n.id === id)) return;
    for(const older of c.notices.filter(n=>n.lineId===line.id&&n.status==='queued'&&n.prepared?.memberIds&&!n.attempted))room.append({event:'notice_unprepared',notice_id:older.id,member_ids:older.prepared!.memberIds!,event_version:1});
    for(const older of c.notices.filter(n=>n.lineId===line.id&&n.status==='queued'&&!n.prepared&&!n.id.includes('-quiet-')))room.append({event:'notice_withdrawn',notice_id:older.id,reason:'同一任务线已有更新回报'});
    if(source?.event==='round_checked')round={...round,checks:source.checks,verdict:source.verdict,resultPath:source.result_path,report:source.report,elapsedMs:source.elapsed_ms,activeSince:null};
    else if(source?.event==='round_interrupted')round={...round,action:source.action,elapsedMs:source.elapsed_ms,activeSince:null,phase:'interrupted'};
    const label = { passed: '通过', failed: '不通过', unverified: '未核对', 'not-applicable':'不适用' };
    const checks = round.checks ?? ['回合正常结束', '结果文件新鲜', '末行格式', MAIN_GIT_CHECK].map(name => ({ name, status: 'unverified' as const, detail: '尚未核对' }));
    const elapsed = roundElapsed(round);
    // O05: title and check summary first — the envelope's two-line digest must carry facts, not boilerplate.
    const title = `任务线${kind === 'interrupted' ? '被打断' : '结果'} · ${line.id} ${line.title} · 第 ${round.n} 轮 · ${round.role === 'review' ? '终验' : '实施'} · 用时 ${Math.ceil(elapsed / 1000)} 秒`;
    const passed = checks.filter(c => c.status === 'passed').length, failed = checks.filter(c => c.status === 'failed').length;
    const unchecked = checks.filter(c => c.status === 'unverified').length, notApplicable = checks.filter(c => c.status === 'not-applicable').length;
    // O05: 不适用 is its own count, not 未核 — a non-git workdir must not look half-checked.
    const summary = failed === 0 && unchecked === 0
      ? `核对：${passed} 项通过${notApplicable ? `（${notApplicable} 项不适用）` : ''}`
      : `核对：${passed} 过 ${failed} 不过 ${unchecked} 未核${notApplicable ? ` ${notApplicable} 不适用` : ''}`;
    const details = checks.filter(c => c.status === 'failed' || c.status === 'unverified').map(c => `${checkDisplayName(c.name)}：${label[c.status]}（${c.detail}）`);
    if(failed||unchecked)details.push('有未通过或未核对的项：返工，或在回复主持人时说明为什么仍可接受。');
    const caller = callerLabel(round.receipt?.callerChecked).replace(/^调用方/, '');
    const planned = gitFactsLabel(round.gitPlanned), ended = gitFactsLabel(round.gitEnded);
    const callerGit = planned === '不适用' && ended === '不适用' ? `调用方：${caller}；Git：不适用` : `调用方：${caller}；派活 Git：${planned}；结束 Git：${ended}`;
    const text = [title, summary, ...details, ...(kind === 'interrupted' || round.phase === 'error' ? [`最后动作：${round.action}`] : []), callerGit, round.receipt?.actual?`实际派给：${round.receipt.actual.displayName}（${round.receipt.actual.provider}/${round.receipt.actual.model}） · ${round.receipt.session}`:'实际派给：未知（旧记录未核对）', ...(round.verdict ? [`文件原文结论：${round.verdict}`] : []), `结果文件：${round.resultPath ?? path.join(line.workdir, round.role === 'review' ? 'REVIEW.md' : 'DELIVERY.md')}`, quoteReport(round.report || '尚未取得')].join('\n');
    room.append({ event: 'notice_queued', notice_id: id, message_id: `dr-${room.id}-${id}`, line_id: line.id, round: round.n, kind, text });
  }
  /** Result facts and outbox enqueue are separate durable steps; scan both terminal facts. */
  repairNotices(room: Room): void {
    if(room.readOnlyReason || room.state.closed)return;
    const c=this.state(room);
    if(!this.delivering.has(room.id))for(const n of c.notices)if(n.status==='queued'&&n.sending)room.append({event:'notice_unknown',notice_id:n.id,member_ids:n.prepared?.memberIds??[n.id],error:'插件在发送后、记录回执前退出；请确认已送到或沿用原编号重试'});
    // O03: a tick scans only the new tail; restore() clears the mark so startup/recovery still scans everything once.
    const from=this.noticeScanSeq.get(room.id)??0,end=room.events.length;
    let index=Math.max(0,Math.min(from,end));
    while(index<end&&room.events[index].seq<=from)index++;
    for(;index<end;index++){
      const event=room.events[index];
      if(event.event==='question_answered'){this.questionAnswerNotice(room,event.question_id);continue;}
      if(event.event!=='round_checked' && event.event!=='round_interrupted')continue;
      const line=controllerLine(c,event.line_id),round=line?.rounds.find(r=>r.n===event.round);
      if(!line || !round)continue;
      this.notifyRound(room,line,round,event.event==='round_interrupted'?'interrupted':'result',event.seq);
    }
    this.noticeScanSeq.set(room.id,room.state.lastSeq);
  }
  async captureControllerTurn(agentId: string, turnId: string): Promise<void> {
    await this.nativeTurns.run(agentId, async () => {
      for (const room of this.store.rooms.values()) {
        const c = room.state.controller;
        if (!c || room.readOnlyReason || room.state.closed || c.agentId !== agentId || c.turns.some(t => t.agentId === agentId && t.turnId === turnId) || room.events.some(e => e.event === 'controller_turn_missed' && e.agent_id === agentId && e.turn_id === turnId)) continue;
        if (c.archived || !this.adapter.isLive(agentId)) { room.append({ event: 'controller_turn_missed', agent_id: agentId, turn_id: turnId, reason: '会话已关闭或本周期未观察到回合；未读取时间线' }); continue; }
        let turn;
        try {
          turn = await this.adapter.readTurn(agentId, turnId);
          if (!turn.found) throw Error('本回合不在可读取范围内');
        } catch (error) { room.append({ event: 'controller_turn_missed', agent_id: agentId, turn_id: turnId, reason: error instanceof Error ? error.message : String(error) }); continue; }
        if (turn.compactions.length) this.resetIntro(room, '本回合出现压缩记录');
        const host = turn.hostTexts.filter(t => !/^\/(?:compact|clear|help)(?:\s|$)/.test(t.trim()) && !c.notices.some(n => n.prepared?.text === t)).join('\n');
        // Empty autonomous turns still record their identity, so compaction is handled once.
        room.append({ event: 'controller_turn', agent_id: agentId, turn_id: turnId, host_text: host, reply_text: turn.text });
      }
    });
  }
  syncRules(room: Room): void { room.writeRecordFile('rules.json', JSON.stringify(this.state(room).rules, null, 2) + '\n'); }
  /** Pass `changes: null` to diff the validated result against the stored rules (F2-I3). */
  async changeRules(room: Room, rules: ControllerRules, changes: string[] | null, _baseSeq = room.state.lastSeq, requestId?: string, rulesSeq = this.state(room).rulesSeq): Promise<string[]> {
    return this.planner.run('plans', () => this.changeRulesInside(room, rules, changes, rulesSeq, requestId));
  }
  private async changeRulesInside(room: Room, rules: ControllerRules, changes: string[] | null, rulesSeq: number, requestId?: string): Promise<string[]> {
    this.requireReady(); this.assertRulesVersion(room, rulesSeq);
    const before = this.state(room).rules;
    const copy=await this.validateRules({...rules,tiers:before.tiers});
    if(copy.defaultReviewTier!==before.defaultReviewTier){const tiers=await this.taskTiers();if(!tiers.some(t=>t.name===copy.defaultReviewTier||t.alias===copy.defaultReviewTier))throw Error('默认终验档不存在；可用：'+tiers.map(t=>t.name).join('、'));}
    // 0.16.1: model validation awaits I/O, so recheck only the rules before writing.
    this.assertRulesVersion(room,rulesSeq);
    // F4-I3: if the host submitted the rules unchanged, the server's own normalisation (refreshed
    // generated names, check flags) is not a change anyone needs to be told about.
    const finalChanges = changes ?? (ruleChanges(before, rules).length ? ruleChanges(before, copy) : []);
    room.append({event:"rules_changed",rules:copy,changes:finalChanges,request_id:requestId??null});this.syncRules(room);
    return finalChanges;
  }
  private async validateRules(rules:ControllerRules):Promise<ControllerRules>{
    const copy = JSON.parse(JSON.stringify(rules)) as ControllerRules;
    const tiers=await this.taskTiers(),names=new Set(tiers.flatMap(t=>t.alias?[t.name,t.alias]:[t.name]));
    // 0.18 presets: room edits preserve the ledger's old tiers; new dispatches read shared settings.
    for (const [key, value] of Object.entries(copy.policies)) if (!Number.isInteger(value) || value <= 0) throw Error(`「${POLICY_LABELS[key as keyof typeof POLICY_LABELS] ?? key}」必须是正整数`);
    for (const rule of copy.temporary) if (rule.enabled && rule.kind === 'remap' && (!names.has(rule.from ?? '') || !names.has(rule.to ?? ''))) throw Error('临时改派引用了不存在的档位');
    return copy;
  }
}
