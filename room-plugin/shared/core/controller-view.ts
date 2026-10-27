import {panelProgress} from './panel-progress.ts';
import {lineChangedSeqs} from './read-watermark.ts';
import {silenceMessage,type ControllerSilence} from './controller-silence.ts';
import {queuedReportCount} from './controller-presentation.ts';
import {callerLabel} from './caller-fact.ts';
import {providerWaitLabel} from './provider-wait.ts';
import type { RoomState } from './state.ts';
import { linePhase, roundElapsed, type ControllerRules, type ControllerRound } from './controller.ts';
import type { RoomEvent } from './record.ts';
import {stageReady,type ExecutionPlan} from './execution-plan.ts';
import {projectAttention,type AttentionItem,type PermissionAgent} from './controller-attention.ts';
import {OBSERVATION_EVENTS} from './controller.ts';
import {roundDispatchProgress, unstartedDispatch, type DispatchProgressView} from './dispatch-progress.ts';
import {STAGE_STUCK_MS,stageSpentMs,taskStageState,taskIdOfStage,type TaskStatus} from './tasks.ts';
import type {ControllerState} from './controller.ts';

export const LINE_LABEL = { dispatching: '派出中', running: '运行中', checking: '待核对', queued: '待送达', delivered: '已送达', interrupted: '被打断', canceled: '回合已取消，命令还在跑', stopped: '已停止', error: '出错', permission: '待批准', pending: '待同意', done: '完成' };
/** v4.1 status words for the view (the server's notice text keeps LINE_LABEL). */
export const LINE_VIEW_LABEL: Record<keyof typeof LINE_LABEL, string> = { ...LINE_LABEL, delivered: '等总控验收', permission: '等你批准' };
export interface ControllerConversation { kind: 'dispatch' | 'notice' | 'system' | 'host' | 'reply'; seq: number; ts: string; title: string; text: string; lineIds: string[]; roundRefs?: {lineId:string;n:number}[]; dispatch?: DispatchProgressView }
export interface ControllerRoundView extends Pick<ControllerRound, 'n' | 'role' | 'config' | 'brief' | 'requestedTier' | 'note' | 'sent' | 'aborted' | 'agentId' | 'phase' | 'action' | 'actionAt' | 'checks' | 'verdict' | 'resultPath' | 'report' | 'processes' | 'processError' | 'unobserved' | 'dispatchUnknown'|'injectionRules'|'receipt'|'waiting'|'gitPlanned'|'gitEnded'|'idleSince'> {
  elapsedMs: number; label: string; quiet: boolean;
  clock?:{elapsedBaseMs:number;activeSince:string|null};retryPending?:boolean;
  dispatch?: DispatchProgressView; plannedAt?: string; startedAt?: string | null;
}
export interface ControllerLineView { lastChangedSeq?:number; phaseNumber?:number; id: string; n: number; title: string; workdir: string; tier: string; done: boolean; archived: boolean; phase: string; label: string; elapsedMs: number; rounds: ControllerRoundView[]; current: ControllerRoundView | null }
/** 0.15 任务台: who works a stage — the latest round dispatched for it, else the controller once the stage was entered. */
export type TaskWorker = { kind: 'controller' } | { kind: 'line'; lineId: string; round: number; provider: string; model: string; label: string; phase: string; agentId: string | null };
export interface TaskStageView { id: string; name: string; added: boolean; state: 'done' | 'current' | 'todo' | 'skipped'; enteredAt: string | null; endedAt: string | null; spentMs: number;
  /** R03: time since the stage was last entered, not the total across visits. */
  clock?:{spentBaseMs:number;quietSince:string|null};
  visitMs: number; quietMs: number; stuck: boolean; worker: TaskWorker | null; lineIds: string[] }
export interface TaskView {
  id: string; n: number; title: string; status: TaskStatus; revision: number; note: string; reason: string | null;
  proposedAt: string; confirmedAt: string | null; endedAt: string | null; current: string | null; currentIndex: number;
  totalMs: number; stuck: boolean; stages: TaskStageView[];
  unregistered: { callId: string; title: string; at: string; stageId: string | null }[];
}
export type FinishArchive = 'ok' | 'taken-over' | 'setting-off' | 'none';
export interface TaskStats { active: number; proposed: number; stuck: number; finished: number; controllerDoing: string[] }
export interface ControllerView {
  questions?:import('./questions.ts').ControllerQuestion[];
  /** 0.15 任务台 rooms only; undefined for rooms created before 0.15. */
  tasks?: TaskView[]; taskStats?: TaskStats;
  controllerBanner?:{fact:ControllerSilence;text:string;queued:number}|null;
  archives?:import('./controller.ts').ArchiveIntent[];
  paused?:boolean;
  attention:AttentionItem[];attentionCount:number;
  executionPlan:ExecutionPlan|null;stageReady:boolean;
  kind: 'controller'; roomId: string; shortName: string; projectDir: string; recordDir: string; baseSeq: number; closed: boolean;
  /** Last ledger entry that is not an observation record; edits compare against this (B9). */
  significantSeq: number;
  health: { phase: string; ready: boolean; text: string; error: string | null; derived?:{part:string;reason:string;at:string}[] };
  controller: { agentId: string | null; provider: string | null; workspaceId: string | null; archived: boolean; setupError: string | null; status: string; pendingCount: number;
    /** R05: whether 结束任务台 can archive this conversation — only one the room created, with the 归档总控 setting on. */
    finishArchive?: FinishArchive };
  rules: ControllerRules; rulesSeq: number; lines: ControllerLineView[]; conversation: ControllerConversation[];
  notices: { id: string; kind: string; text: string; status: string; error: string | null }[];
  /** F4-A5: decided dispatch requests, so a dialog left open on another device can say what won and when. */
  decided?: { id: string; approved: boolean; decidedAt: string | null; dispatch?: DispatchProgressView }[];
  /** F4-m2: the panel title's "N 等你"; the composer pill shows the same number. */
  waitingCount?: number;
  pending: { id: string; input: import('./controller.ts').DispatchInput; config: import('./controller.ts').TierRule;reason?:string|null;receipt?:import('./dispatch-receipt.ts').DispatchReceipt|null; dispatch?: DispatchProgressView }[];
}
function taskViews(c: ControllerState, lines: ControllerLineView[], now: number, stuckMs: number, live?: {status:string}): { tasks: TaskView[]; stats: TaskStats } | null {
  if (!c.tasksRequired) return null;
  const serving = new Map<string, { lineId: string; lineN: number; n: number; plannedAt: number; round:ControllerRound }[]>();
  for (const l of c.lines) for (const r of l.rounds) if (r.taskStage) { const list = serving.get(r.taskStage) ?? []; list.push({ lineId: l.id, lineN: l.n, n: r.n, plannedAt: Date.parse(r.plannedAt),round:r }); serving.set(r.taskStage, list); }
  const tasks = [...(c.tasks ?? [])].sort((a, b) => a.n - b.n).map((t): TaskView => {
    const waiting=(c.questions??[]).some(q=>q.answer===null&&q.taskId===t.id)||c.pending.some(p=>p.decision===null&&taskIdOfStage(p.input.taskStage??'')===t.id)||c.lines.some(l=>!l.done&&l.rounds.some(r=>taskIdOfStage(r.taskStage??'')===t.id)&&['permission','pending'].includes(linePhase(l)));
    const stages = t.stages.map((st): TaskStageView => {
      const list = serving.get(st.id) ?? [];
      const latest = list.reduce<typeof list[number] | undefined>((best, x) => !best || x.plannedAt > best.plannedAt || x.plannedAt === best.plannedAt && x.n > best.n ? x : best, undefined);
      const line = latest && lines.find(l => l.id === latest.lineId), round = latest && line?.rounds.find(r => r.n === latest.n);
      const state = taskStageState(t, st), spentMs = stageSpentMs(st, now), visitMs = state === 'current' && st.enteredAt ? Math.max(0, now - Date.parse(st.enteredAt)) : 0;
      // 0.15.6: active work and host gates are not stalls; only time since the latest stage activity counts.
      // 0.16.0 fix: only the current stage needs activity; turns append in timestamp order.
      let quietMs=0,quietSince:string|null=null;
      if(state==='current'&&st.enteredAt){
        let latest=Date.parse(st.enteredAt);
        if(list.length){for(const x of list)for(const at of [x.round.plannedAt,x.round.actionAt,x.round.endedAt])if(at)latest=Math.max(latest,Date.parse(at));}
        else if(c.turns.length)latest=Math.max(latest,Date.parse(c.turns[c.turns.length-1].ts));
        quietMs=Math.max(0,now-latest);quietSince=new Date(latest).toISOString();
      }
      const busy=list.length?c.lines.some(l=>!l.done&&l.rounds.at(-1)?.taskStage===st.id&&(!!l.rounds.at(-1)?.waiting||['dispatching','running','checking','queued'].includes(linePhase(l)))):live?.status==='running';
      return { id: st.id, name: st.name, added: st.added, state, enteredAt: st.enteredAt, endedAt: st.endedAt, spentMs, visitMs, quietMs,clock:{spentBaseMs:st.spentMs,quietSince}, stuck: state==='current'&&!busy&&!waiting&&quietMs > stuckMs,
        worker: line && round ? { kind: 'line', lineId: line.id, round: round.n, provider: round.config.provider, model: round.config.model, label: round.label, phase: round.phase, agentId: round.agentId } : st.enteredAt ? { kind: 'controller' } : null,
        lineIds: [...new Set([...list].sort((a, b) => a.lineN - b.lineN).map(x => x.lineId))] };
    });
    return { id: t.id, n: t.n, title: t.title, status: t.status, revision: t.revision, note: t.note, reason: t.reason, proposedAt: t.proposedAt, confirmedAt: t.confirmedAt, endedAt: t.endedAt,
      current: t.current, currentIndex: stages.findIndex(st => st.id === t.current), totalMs: t.confirmedAt ? Math.max(0, (t.endedAt ? Date.parse(t.endedAt) : now) - Date.parse(t.confirmedAt)) : 0,
      stuck: stages.some(st => st.stuck), stages, unregistered: t.unregistered.map(u => ({ ...u, stageId: u.stageId ?? null })) };
  });
  const active = tasks.filter(t => t.status === 'active');
  return { tasks, stats: { active: active.length, proposed: tasks.filter(t => t.status === 'proposed').length, stuck: active.filter(t => t.stuck).length, finished: tasks.filter(t => t.status === 'done' || t.status === 'dropped').length,
    controllerDoing: active.filter(t => t.stages[t.currentIndex]?.worker?.kind === 'controller').map(t => t.id) } };
}
export function buildControllerView(s: RoomState, events: RoomEvent[], live: { status: string; live?: boolean; pendingPermissions: unknown[] } | undefined, health: ControllerView['health'], now = Date.now(),agents=new Map<string,PermissionAgent>(),options:{stuckMs?:number;archiveController?:boolean}={}): ControllerView {
  const c = s.controller!,changed=lineChangedSeqs(c,events);
  const lines = c.lines.map(line => {
    const rounds = line.rounds.map(r => ({dispatch:roundDispatchProgress(r,line.workdir,c.pending.find(p=>p.id===r.approvalPendingId)),plannedAt:r.plannedAt,startedAt:r.startedAt,gitPlanned:r.gitPlanned,gitEnded:r.gitEnded, waiting:r.waiting,receipt:r.receipt,injectionRules:r.injectionRules,dispatchUnknown:r.dispatchUnknown,n: r.n, role: r.role, requestedTier: r.requestedTier, note: r.note, sent: r.sent, aborted: r.aborted, config: { ...r.config }, brief: r.brief, agentId: r.agentId, idleSince: r.idleSince, phase: r.phase, action: r.action, actionAt: r.actionAt, checks: r.checks, verdict: r.verdict, resultPath: r.resultPath, report: r.report, processes: r.processes, processError: r.processError, unobserved: r.unobserved, elapsedMs: roundElapsed(r, now),clock:{elapsedBaseMs:r.elapsedMs,activeSince:r.activeSince},retryPending:!!r.waiting&&r.waiting.retryAt!==null&&r.waiting.retryAt>now, label: r.waiting?providerWaitLabel(r.waiting,now):LINE_VIEW_LABEL[r.phase], quiet: !!r.quietEpisode }));
    const phase = linePhase(line);
    return { lastChangedSeq:changed[line.id]??0,phaseNumber:line.phaseNumber, id: line.id, n: line.n, title: line.title, workdir: line.workdir, tier: line.tier, done: line.done, archived: line.rounds.every(r=>!r.agentId||line.archivedAgents.includes(r.agentId)), phase, label: !line.done&&rounds.at(-1)?.waiting?providerWaitLabel(rounds.at(-1)!.waiting!,now):LINE_VIEW_LABEL[phase], elapsedMs: rounds.reduce((sum, r) => sum + r.elapsedMs, 0), rounds, current: rounds.at(-1) ?? null };
  });
  const conversation: ControllerConversation[] = [];
  for (const e of events) {
    if (e.event === 'round_planned') {
      const line = c.lines.find(l => l.id === e.line_id)!;
      const round=line.rounds.find(r=>r.n===e.round)!;
      const dispatchText=`${line.id} ${line.title} · 第 ${e.round} 轮 · ${e.role==='review'?'终验':'实施'} · ${round.sent?'已派：':'计划：'}${round.receipt?.actual?.displayName??'实际模型未知'} · ${round.receipt?.session??(round.newSession?'新会话':'原会话')} · ${callerLabel(round.receipt?.callerChecked)}`;
      const previous = conversation.at(-1);
      if (previous?.kind === 'dispatch' && !previous.lineIds.includes(line.id)) { if (!previous.lineIds.includes(line.id)) previous.lineIds.push(line.id); previous.roundRefs!.push({lineId:line.id,n:e.round}); previous.text += '\n'+dispatchText; }
      else conversation.push({ kind: 'dispatch', seq: e.seq, ts: e.ts, title: '派出任务线', text: dispatchText, lineIds: [line.id], roundRefs: [{lineId:line.id,n:e.round}] });
    } else if (e.event === 'notice_queued' && e.kind === 'host') conversation.push({ kind: 'host', seq: e.seq, ts: e.ts, title: '你', text: e.text, lineIds: [] });
    else if (e.event === 'notice_delivered') {
      const members=c.notices.filter(n=>(e.member_ids??[e.notice_id]).includes(n.id));
      const reports=members.filter(n=>n.kind!=='host');
      if(reports.length)conversation.push({kind:reports.every(n=>n.kind==='system')?'system':'notice',seq:e.seq,ts:e.ts,title:reports.length>1?'合并回报':reports[0].kind==='result'?'结果通知':reports[0].kind==='interrupted'?'任务线被打断':'系统',text:reports.map(n=>n.text).join('\n\n'),lineIds:[...new Set(reports.flatMap(n=>n.lineId?[n.lineId]:[]))],roundRefs:reports.flatMap(n=>n.kind==='result'&&n.lineId&&n.round!=null?[{lineId:n.lineId,n:n.round}]:[])});
    } else if (e.event === 'controller_turn') {
      if (e.host_text) conversation.push({ kind: 'host', seq: e.seq, ts: e.ts, title: '你 · 原生会话', text: e.host_text, lineIds: [] });
      if (e.reply_text) conversation.push({ kind: 'reply', seq: e.seq, ts: e.ts, title: '总控', text: e.reply_text, lineIds: [] });
    } else if (e.event === 'controller_turn_missed') conversation.push({kind:'system',seq:e.seq,ts:e.ts,title:'原生对话',text:'插件不在期间的这段对话请到原生页看。',lineIds:[]});
    else if (e.event === 'dispatch_rejected') conversation.push({ kind: 'system', seq: e.seq, ts: e.ts, title: '派活未发出', text: e.reason, lineIds: [], dispatch:unstartedDispatch(c.commands.find(cmd=>cmd.id===e.command_id)?.acceptedAt??null,'rejected') });
  }
  // O04: a 任务台 room only needs the dispatch records and system entries for its history panel;
  // a legacy room still renders the whole transcript.
  const shownConversation = c.tasksRequired ? conversation.filter(e => e.kind === 'dispatch' || e.kind === 'system') : conversation;
  const attention=s.closed?{items:[],count:0}:projectAttention(c,agents);
  let significantSeq=0;for(let i=events.length-1;i>=0;i--)if(!OBSERVATION_EVENTS.has(events[i].event)){significantSeq=events[i].seq;break;}
  const view: ControllerView = {controllerBanner:c.silence?.banner?{fact:c.silence.banner,text:silenceMessage(c.silence.banner,queuedReportCount(c.notices),now),queued:queuedReportCount(c.notices)}:null,archives:c.archives?.map(a=>({...a})),paused:!!c.paused,attention:attention.items,attentionCount:attention.count, executionPlan:c.executionPlan,stageReady:stageReady(c.executionPlan,c.lines,c.pending),kind: 'controller', roomId: s.roomId, shortName: s.shortName, projectDir: s.projectDir, recordDir: s.recordDir, baseSeq: s.lastSeq, significantSeq, closed: !!s.closed, health, controller: { agentId: c.agentId, provider: c.provider, workspaceId: c.workspaceId ?? c.plan?.workspaceId ?? null, archived: c.archived, setupError: c.setupError, status: c.archived ? '已归档' : live?.live ? live.status : '本周期未观察', pendingCount: live?.pendingPermissions.length ?? 0 }, rules: c.rules, rulesSeq: c.rulesSeq, lines, conversation: shownConversation, notices: c.notices.filter(n => n.status === 'queued' || n.status === 'unknown').map(n => ({ id: n.id, kind: n.kind, text: n.text, status: n.status, error: n.error })), decided: c.pending.filter(p => p.decision !== null).map(p => ({ id: p.id, approved: p.decision === true, ...(p.decision===false?{dispatch:unstartedDispatch(p.acceptedAt??null,'rejected')}:{}), decidedAt: events.findLast(e => e.event === 'dispatch_decided' && e.pending_id === p.id)?.ts ?? null })), pending: c.pending.filter(p => p.decision === null).map(p => ({ id: p.id, input: p.input, config: p.config,dispatch:unstartedDispatch(p.acceptedAt??null,'pending_approval'),receipt:p.receipt??null,reason:p.invalidationReason?p.reason:null })) };
  const taskData = taskViews(c, lines, now, options.stuckMs ?? STAGE_STUCK_MS, live);
  if (taskData) { view.tasks = taskData.tasks; view.taskStats = taskData.stats; }
  // R05: the same ownership test SessionArchiver.controller applies when the room closes.
  view.controller.finishArchive = !c.agentId || c.archived ? 'none' : c.plan?.source !== 'new' || c.plan.agentId !== c.agentId ? 'taken-over' : options.archiveController === false ? 'setting-off' : 'ok';
  // F4-m2: the pill and the panel title count the same things; 0.15 adds tasks waiting for the host's confirmation.
    view.questions=(c.questions??[]).map(q=>({...q,options:q.options.map(o=>({...o}))}));
    view.waitingCount = panelProgress(view).counts.attention + (taskData?.stats.proposed ?? 0) + (s.closed?0:(c.questions??[]).filter(q=>q.answer===null).length);
  return view;
}

// 0.19 perf: time keeps moving locally when an unchanged reply carries no view payload.
export function advanceControllerView(view:ControllerView,now:number):ControllerView{
 const span=(at:string|null)=>at?Math.max(0,now-Date.parse(at)):0;
 const lines=view.lines.map(line=>{
  const rounds=line.rounds.map(r=>({...r,elapsedMs:r.clock?r.clock.elapsedBaseMs+span(r.clock.activeSince):r.elapsedMs,label:r.waiting?providerWaitLabel(r.waiting,now):r.label}));
  return {...line,rounds,current:rounds.at(-1)??line.current,elapsedMs:rounds.length?rounds.reduce((sum,r)=>sum+r.elapsedMs,0):line.elapsedMs,label:!line.done&&rounds.at(-1)?.waiting?providerWaitLabel(rounds.at(-1)!.waiting!,now):line.label};
 });
 return {...view,lines,controllerBanner:view.controllerBanner?{...view.controllerBanner,text:silenceMessage(view.controllerBanner.fact,view.controllerBanner.queued,now)}:view.controllerBanner,tasks:view.tasks?.map(t=>({...t,totalMs:t.stages.some(st=>!!st.clock)&&t.confirmedAt?Math.max(0,(t.endedAt?Date.parse(t.endedAt):now)-Date.parse(t.confirmedAt)):t.totalMs,stages:t.stages.map(st=>st.clock?{...st,spentMs:st.clock.spentBaseMs+(st.enteredAt&&!st.endedAt?span(st.enteredAt):0),worker:st.worker?.kind==='line'?{...st.worker,label:lines.find(l=>l.id===(st.worker as Extract<TaskWorker,{kind:'line'}>).lineId)?.rounds.find(r=>r.n===(st.worker as Extract<TaskWorker,{kind:'line'}>).round)?.label??st.worker.label}:st.worker,visitMs:st.state==='current'?span(st.enteredAt):0,quietMs:span(st.clock.quietSince)}:st)}))};
}
