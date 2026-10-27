// controller-1 facts and reducer. No daemon or filesystem access belongs here.
import type {DispatchReceipt} from './dispatch-receipt.ts';
import {questionSpec,type ControllerQuestion,type QuestionOption} from './questions.ts';
import type { RoomEvent } from './record.ts';
import { providerTransport } from './transport.ts';
import {parsePlan, validatePlanChange, type ExecutionPlan, type PlanDefinition} from './execution-plan.ts';
import {TASK_ID,STAGE_ID,checkTitle,checkStageNames,checkNote,checkReason,closeTask,enterStage,findStage,findTask,freshStage,isLastStage,newTask,stageIndexOf,stageIds,type ControllerTask,type TaskActor,type TaskStageSpec} from './tasks.ts';

export interface TierRule extends Record<string,unknown> {
  overrides?: {model?:string;thinking?:string;fast?:boolean};
  name: string; purpose: string; provider: string; model: string; thinking: string | null; mode: string | null; alias?: string;
  fast: boolean; terminal: boolean; approval: boolean; independent: boolean; unchecked?: boolean;
  terminalSafe?: boolean; terminalReason?: string;
  /** True while the display name still tracks `<model> · <alias>`; any host-typed name sets it false. */
  nameIsGenerated?: boolean;
}
/** Compares an already-validated rules table against the stored one. Tiers match by stable
 *  alias (id) so a regenerated or host-renamed display name reports 改名, never 新增+移除. */
export function ruleChanges(before: ControllerRules, after: ControllerRules): string[] {
  const changes: string[] = [];
  const key = (t: TierRule) => t.alias ?? t.name;
  for (const tier of after.tiers) {
    const old = before.tiers.find(t => key(t) === key(tier)) ?? before.tiers.find(t => t.name === tier.name);
    if (!old) { changes.push(`新增档位 ${tier.name}`); continue; }
    for (const [k, value] of Object.entries(tier)) {
      if (k === 'nameIsGenerated') continue;
      if (JSON.stringify(value) !== JSON.stringify(old[k as keyof typeof old])) changes.push(k === 'name' ? `档位 ${key(tier)} 改名：${old.name} → ${tier.name}` : `${tier.name} ${k}：${JSON.stringify(old[k as keyof typeof old])} → ${JSON.stringify(value)}`);
    }
  }
  for (const old of before.tiers) if (!after.tiers.some(t => key(t) === key(old))) changes.push(`移除档位 ${old.name}`);
  for (const rule of after.temporary) if (JSON.stringify(rule) !== JSON.stringify(before.temporary.find(t => t.id === rule.id))) changes.push(`临时指令「${rule.name}」${rule.enabled ? '启用' : '停用'}：${rule.text}`);
  for (const old of before.temporary) if (!after.temporary.some(t => t.id === old.id)) changes.push(`移除临时指令「${old.name}」`);
  for (const [key2, value] of Object.entries(after.policies)) { const k = key2 as keyof ControllerRules['policies']; if (value !== before.policies[k]) changes.push(`派活规矩「${policyName(k)}」：${policyValue(k, before.policies[k])} → ${policyValue(k, value)}`); }
  for (const rule of after.guidance) if (JSON.stringify(rule) !== JSON.stringify(before.guidance.find(g => g.name === rule.name))) changes.push(`规矩「${rule.name}」：${rule.text}`);
  return changes;
}
export interface TemporaryRule {
  id: string; name: string; kind: 'remap' | 'text'; since: string; enabled: boolean;
  from?: string; to?: string; text: string;
}
export interface ControllerRules {
  defaultReviewTier?:string;
  tiers: TierRule[]; temporary: TemporaryRule[];
  policies: { maxRunning: number; reportChars: number; reworkIdleMs: number; reworkTokens: number; quietMs: number };
  guidance: { name: string; application: 'auto' | 'text'; text: string }[];
}
export function defaultControllerRules(): ControllerRules {
  const tier = (name: string, purpose: string, provider: string, model: string, thinking: string | null, mode: string | null, extra: Partial<TierRule> = {}): TierRule => ({ name, purpose, provider, model, thinking, mode, fast: false, terminal: provider !== 'devin', approval: false, independent: false, ...extra });
  return {
    tiers: [
      tier('照做', '规格清楚、照做为主：换素材、改配置、按单补测试', 'devin', 'swe-2-max', null, 'bypass'),
      tier('标准', '细节多、比照做复杂：焦点、键盘、无障碍', 'codex', 'gpt-6.1-sol', 'xhigh', 'full-access'),
      tier('复杂', '多模块、跨进程、平台行为', 'claude', 'opus', 'high', 'bypassPermissions'),
      tier('高风险', '数据安全、不可逆、根因不明', 'claude', 'opus', 'xhigh', 'bypassPermissions', { approval: true }),
      tier('终验', '每条线收尾，独立会话', 'claude', 'opus', 'xhigh', 'bypassPermissions', { independent: true }),
    ],
    temporary: [
      { id: 'implementation-remap', name: '实施只派 SWE-2 和 Sol，不派 Opus', kind: 'remap', since: '2026-09-30', enabled: true, from: '复杂', to: '标准', text: '复杂档临时改派 Sol xhigh；终验不受影响。' },
      { id: 'fast-scope', name: 'Sol 开快速档：仅 v4 改版、手机 P4', kind: 'text', since: '2026-10-01', enabled: true, text: '仅 v4 改版、手机 P4 的 Sol 实施使用 --fast；其他线默认不开，终验一律不开。' },
    ],
    policies: { maxRunning: 4, reportChars: 200, reworkIdleMs: 3600000, reworkTokens: 300000, quietMs: 600000 },
    guidance: [
      { name: '同时在跑', application: 'auto', text: '最多 4 条；不同线的工作目录不能相同、互相包含。' },
      { name: '一条线一个会话', application: 'auto', text: '返工接着原会话；空闲超过 1 小时或上下文超过 30 万时提示新开。' },
      { name: '回报长度', application: 'auto', text: '新轮次的回报章节与最终回复各不超过 200 字，交付时机械核对。' },
      { name: '换家接手', application: 'text', text: '同一批失败两次换一家；中途断了先由 SWE-2 顶上，在已有改动上继续。' },
      { name: '收尾', application: 'text', text: '终验通过就本地提交；推送、合主线、动真实数据要先问主持人。' },
    ],
  };
}
/** Only used at room creation; replay retains the recorded legacy rules. */
/** F5: the rules table's own names for the policy fields; errors use them instead of the keys. */
export const POLICY_LABELS: Record<keyof ControllerRules['policies'], string> = { maxRunning:'同时在跑 · 上限条数',reportChars:'回报长度 · 字',reworkIdleMs:'返工原会话空闲阈值 · 分钟',reworkTokens:'返工上下文阈值 · tokens',quietMs:'没有动静阈值 · 分钟' };
/** F5-notice: the field name as the rules table shows it, without the unit suffix (the value carries the unit). */
export function policyName(key: keyof ControllerRules['policies']): string { return (POLICY_LABELS[key] ?? key).split(' · ')[0]; }
/** F5-notice: a policy value in words — durations in minutes, counts with their unit. */
export function policyValue(key: keyof ControllerRules['policies'], value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  if (key === 'reworkIdleMs' || key === 'quietMs') return `${+(value / 60000).toFixed(2)} 分钟`;
  return `${value} ${{ maxRunning: '条', reportChars: '字', reworkTokens: 'tokens' }[key]}`;
}
export function newControllerRules(): ControllerRules {
  const rules = defaultControllerRules();
  const names = ['SWE-2 · 照做','SWE-2 · 标准','Sol · 复杂','Opus · 高风险','Opus · 终验'];
  rules.tiers = rules.tiers.map((tier,i)=>({...tier,alias:tier.name,name:names[i],nameIsGenerated:true,
    ...(i < 2 ? {provider:'devin',model:'swe-2-max',thinking:null,mode:'bypass',terminal:false} :
      i === 2 ? {provider:'codex',model:'gpt-6.1-sol',thinking:'xhigh',mode:'full-access',terminal:true} : {})}));
  rules.defaultReviewTier='终验';
  rules.temporary = rules.temporary.filter(rule=>rule.kind==='text');
  return rules;
}
export type RoundRole = 'implementation' | 'review';
export const DISPATCH_STEPS = ['config', 'workspace', 'session', 'send'] as const;
export type DispatchStep = typeof DISPATCH_STEPS[number];
/** Compact ledger facts for initial dispatch; resume does not restart these clocks. */
export interface DispatchProgressFacts {
  starts: Partial<Record<DispatchStep, string>>;
  configCheckedAt?: string; configDisplayName?: string | null; workspaceReadyAt?: string;
  sentAt?: string; abortedAt?: string; rejectedAt?: string;
  lastError?: { ts: string; action: string };
}
export type LinePhase = 'dispatching' | 'running' | 'checking' | 'queued' | 'delivered' | 'interrupted' | 'canceled' | 'stopped' | 'error' | 'permission' | 'pending' | 'done';
export type FactStatus = 'passed' | 'failed' | 'unverified'|'not-applicable';
export interface FactCheck { name: string; status: FactStatus; detail: string }
export interface ProcessIdentity { pid: number; created_at: string; command_hash: string; summary: string; elapsed_ms: number }
export interface DispatchInput { /** 0.15: the task stage this dispatch serves, e.g. T3.2. */ taskStage?:string; model?:string;thinking?:string;reuseAgentId?:string; brief: string; tier: string; workdir: string; title: string; fast?: boolean; note?: string; line?: string; role?: RoundRole; newSession?: boolean; phaseNumber?: number }
export interface ControllerCommandInput { requestId: string; roomId: string; command: string; line: string | null; options: Record<string, string | boolean>; callerId: string | null; queryId?: string }
export interface ControllerCommandResult { ok: boolean; line: string | null; agentId: string | null; status: string; receipt?:DispatchReceipt|null; commandId?: string; error?: string; pendingId?: string; duplicate?: boolean; lines?: Record<string, unknown>[]; executionPlan?: ExecutionPlan|null; paused?: boolean; note?: string; todo?: string; task?: string; tasks?: string[] }
export interface ArchiveIntent {id:string;principle:'review'|'implementation'|'replaced'|'controller';target:string;kind:'agent'|'workspace';lineId:string|null;round:number|null;triggerNotice:string|null;status:'queued'|'sending'|'success'|'failed'|'unknown'|'deferred';reason:string}
export type ControllerEvent =
 | {event:'controller_rpc_completed';request_id:string;action:string;fingerprint:string;reply:{ok:boolean;seq:number|null;error:string|null;code:string|null;duplicate:boolean;result?:Record<string,unknown>}}
 | {event:'controller_silence_observed';agent_id:string;since:string;turn_id:string|null;status:string}
 | {event:'controller_activity_observed';agent_id:string;at:string}
 | {event:'controller_banner_shown';banner:import('./controller-silence.ts').ControllerSilence}
 | {event:'controller_banner_cleared';episode:string;reason:string}
 | {event:'controller_restart_requested';agent_id:string;turn_id:string|null;request_id:string}
 | {event:'controller_restart_canceled';request_id:string}
 | {event:'controller_restart_completed';request_id:string;sent:boolean}
 | {event:'controller_rebound';previous_agent_id:string;agent_id:string;request_id:string|null}
 | {event:'round_git_planned'|'round_git_checked';line_id:string;round:number;facts:import('./git-facts.ts').GitFacts;main_digest?:string|null}
 | {event:'round_config_checked';line_id:string;round:number;thinking:string|null;unchecked:boolean;name:string;display_name?:string|null}
 | {event:'round_step_started';line_id:string;round:number;step:DispatchStep}
 | {event:'round_workspace_ready';line_id:string;round:number}
 | {event:'round_provider_wait';line_id:string;round:number;wait:import('./provider-wait.ts').ProviderWait|null}
 | {event:'pending_receipt_planned';pending_id:string;receipt:DispatchReceipt}
 | {event:'session_archive_intended';archive_id:string;principle:ArchiveIntent['principle'];target:string;kind:ArchiveIntent['kind'];line_id:string|null;round:number|null;trigger_notice:string|null}
 | {event:'session_archive_attempted';archive_id:string}
 | {event:'session_archive_finished';archive_id:string;status:'success'|'failed'|'unknown'|'deferred';reason:string}
 | {event:'session_archive_retried';archive_id:string;actor:'host'}
 /** 0.13.2 C05: project_id is optional; 0.13.1 records without it still replay and are matched by root only. */
 | {event:'round_project_created';line_id:string;round:number;project_root:string;project_id?:string}
 /** 0.13.2 C05: absent=true records that the room's own project is already gone (removed elsewhere, or the root now belongs to a re-created project); nothing was removed. */
 | {event:'project_removed';project_root:string;project_id:string|null;absent?:boolean}
  | {event:'round_session_name_planned';line_id:string;round:number;title:string;prefs_version:number;date:string;role:string}
  | {event:'controller_session_name_planned';title:string;prefs_version:number;date:string}
  | {event:'delivery_next_requested';line_id:string;round:number;step:'review'|'rework';actor:'host';reason:string}
  | {event:'dispatch_approval_pinned';pending_id:string;fingerprint:string}
  | {event:'dispatch_approval_invalidated';pending_id:string;reason:'内容已改';input:DispatchInput;config:TierRule}
  | {event:'round_approval_linked';line_id:string;round:number;pending_id:string}
  | {event:'round_receipt_planned';line_id:string;round:number;receipt:DispatchReceipt}
  | {event:'round_config_verified';line_id:string;round:number;receipt:DispatchReceipt}
  | {event:'report_injection_detected';line_id:string;round:number;rule_ids:string[]}
  | {event:'room_pause_changed';paused:boolean;actor:'host'}
  | {event:'room_timezone_set';timezone:string}
  | {event:'controller_protocol_upgraded';from:'controller-1'|'controller-2';to:'controller-2';features:string[];min_writer_version:string}
  | {event:'question_asked';question_id:string;n:number;question:string;options:QuestionOption[];recommend:string;task_id:string|null;command_id:string}
  | {event:'question_answered';question_id:string;key:string;actor:'host';request_id:string}
  | {event:'execution_plan_registered';revision:number;definition:PlanDefinition;command_id:string}
  | {event:'execution_stage_entered';phase:number;previous:number|null;command_id:string}
  | {event:'execution_stage_ready';phase:number;hint:string;line_ids:string[]}
  /** 0.15 任务台: rooms created from 0.15 on record tasks; dispatches there must name a task stage. */
  | {event:'tasks_enabled'}
  | {event:'task_proposed';task_id:string;n:number;title:string;note:string;stages:TaskStageSpec[];command_id:string}
  | {event:'task_revised';task_id:string;revision:number;title:string;note:string;stages:TaskStageSpec[];command_id:string}
  | {event:'task_confirmed';task_id:string;revision:number;actor:'host';request_id:string}
  | {event:'task_declined';task_id:string;actor:'host';request_id:string}
  | {event:'task_stage_entered';task_id:string;stage_id:string;previous:string|null;actor:TaskActor;reason:string|null;command_id:string|null;request_id:string|null}
  | {event:'task_stage_added';task_id:string;stage_id:string;name:string;after:string|null;command_id:string|null}
  | {event:'task_renamed';task_id:string;title:string;actor:'host';request_id:string}
  | {event:'task_done';task_id:string;actor:'controller'|'host';skip_rest:boolean;command_id:string|null;request_id:string|null}
  | {event:'task_dropped';task_id:string;actor:'controller'|'host';reason:string;command_id:string|null;request_id:string|null}
  /** Observation: the controller opened a native sub-agent (not through the room); stage = the latest entered one, if any. */
  | {event:'task_subagent_unregistered';call_id:string;title:string;stage_id:string|null}
  | {event:'round_dispatch_unknown';line_id:string;round:number;reason:string}
  | {event:'controller_workspace_ready';workspace_id:string}
  | { event: 'controller_planned'; plan: ControllerPlan }
  | { event: 'controller_creation_recovered'; create_key: string; agent_id: string | null; reason: string }
  | { event: 'controller_close_requested'; archive: boolean }
  | { event: 'controller_setup_aborted'; reason: string }
  | { event: 'command_accepted'; command_id: string; fingerprint: string; input: ControllerCommandInput; caller_checked: boolean }
  | { event: 'command_completed'; command_id: string; result: ControllerCommandResult }
  | { event: 'controller_bound'; agent_id: string; provider: string; source: 'new' | 'existing'; workspace_id: string; system_prompt: boolean }
  | { event: 'controller_intro_reset'; reason: string }
  | { event: 'controller_archived'; agent_id: string }
  | { event: 'controller_turn'; agent_id: string; turn_id: string; host_text: string; reply_text: string }
  | { event: 'controller_turn_missed'; agent_id: string; turn_id: string; reason: string }
  | { event: 'rules_changed'; rules: ControllerRules; changes: string[] }
  | { event: 'line_created'; command_id?: string; line_id: string; n: number; title: string; workdir: string; tier: string;phase_number?:number;pending_id?:string;task_stage?:string }
  | { event: 'round_planned'; line_id: string; round: number; role: RoundRole; config: TierRule; brief: string; text: string; create_key: string; message_id: string; main_digest: string | null; new_session: boolean; reuse_agent_id?: string; command_id?: string; requested_tier?: string; note?: string; task_stage?: string; report_chars?:number }
  | { event: 'round_workspace'; line_id: string; round: number; workspace_id: string; owned: boolean }
  /** 0.13.2 C04: durable intent before the host call: stable host key, and the project roots that existed before (null = unknown). */
  | { event: 'round_workspace_intended'; line_id: string; round: number; idempotency_key: string; projects_before: string[] | null }
  | { event: 'round_creation_recovered'; line_id: string; round: number; create_key: string; adopted_agent_id: string | null; reason: string }
  | { event: 'round_aborted'; line_id: string; round: number; agent_id: string | null; reason: string }
  | { event: 'round_started'; line_id: string; round: number; agent_id: string; epoch: string | null }
  | { event: 'round_sent'; line_id: string; round: number }
  | { event: 'round_progress'; line_id: string; round: number; phase: LinePhase; action: string }
  | { event: 'round_activity'; line_id: string; round: number; action: string; observed_at: string }
  | { event: 'round_turn_ended'; line_id: string; round: number; turn_id: string | null; elapsed_ms: number }
  | { event: 'round_observation'; line_id: string; round: number; observed: boolean; elapsed_ms: number }
  | { event: 'quiet_changed'; line_id: string; round: number; episode: string; active: boolean }
  | { event: 'notice_withdrawn'; notice_id: string; reason: string }
  | { event: 'round_checked'; line_id: string; round: number; checks: FactCheck[]; verdict: string | null; result_path: string; report: string; elapsed_ms: number }
  | { event: 'round_interrupted'; line_id: string; round: number; action: string; elapsed_ms: number;permission_expired?:boolean }
  | { event: 'round_resumed'; line_id: string; round: number; message_id: string; text: string; epoch: string | null; command_id?: string }
  | { event: 'notice_queued'; notice_id: string; message_id: string; line_id: string | null; round: number | null; kind: 'result' | 'interrupted' | 'host' | 'system'; text: string }
  | { event: 'notice_prepared'; notice_id: string; agent_id: string; text: string; intro_version: number; rules_seq: number;member_ids?:string[];batch_message_id?:string }
  | { event: 'notice_sending';notice_id:string;member_ids:string[] }
  | { event: 'notice_unprepared';notice_id:string;member_ids:string[] }
  | { event: 'notice_delivered'; notice_id: string; agent_id: string;member_ids?:string[];automatic?:boolean;sent_at?:number }
  | { event: 'notice_unknown'; notice_id: string; error: string;member_ids?:string[] }
  | { event: 'notice_retry'; notice_id: string; error: string }
  | { event: 'notice_decided'; notice_id: string; decision: 'delivered' | 'retry';member_ids?:string[] }
  | { event: 'dispatch_rejected'; input: DispatchInput; reason: string; command_id?: string }
  | { event: 'dispatch_pending'; pending_id: string; input: DispatchInput; config: TierRule; command_id?: string;batch_id?:string }
  | { event: 'dispatch_decided'; pending_id: string; approved: boolean; reason: string }
  | { event: 'process_ownership'; line_id: string; round: number; roots: ProcessIdentity[]; children: ProcessIdentity[] }
  | { event: 'stop_requested'; line_id: string; round: number; command_id?: string }
  | { event: 'processes_found'; line_id: string; round: number; processes: ProcessIdentity[]; error?: string }
  | { event: 'processes_killed'; line_id: string; round: number; pids: number[]; exited?: number[]; failed: { pid: number; reason: string }[] }
  | { event: 'processes_confirmed_clear'; line_id: string; round: number; reason: string }
  | { event: 'line_finish_requested'; line_id: string; commit: string | null; note: string; archive: boolean; command_id?: string }
  | { event: 'line_archived'; line_id: string; agent_ids: string[]; workspace_ids: string[] }
  | { event: 'line_done'; line_id: string };

export const CONTROLLER_FIELDS = {
 controller_rpc_completed:['request_id','action','fingerprint','reply'],controller_silence_observed:['agent_id','since','turn_id','status'],controller_activity_observed:['agent_id','at'],controller_banner_shown:['banner'],controller_banner_cleared:['episode','reason'],controller_restart_requested:['agent_id','turn_id','request_id'],controller_restart_canceled:['request_id'],controller_restart_completed:['request_id','sent'],controller_rebound:['previous_agent_id','agent_id','request_id'],
 round_git_planned:['line_id','round','facts'],round_git_checked:['line_id','round','facts'],
 round_config_checked:['line_id','round','thinking','unchecked','name'],
 round_step_started:['line_id','round','step'],round_workspace_ready:['line_id','round'],
 round_provider_wait:['line_id','round','wait'],
 pending_receipt_planned:['pending_id','receipt'],
 round_project_created:['line_id','round','project_root'],round_workspace_intended:['line_id','round','idempotency_key','projects_before'],project_removed:['project_root','project_id'],
 session_archive_intended:['archive_id','principle','target','kind','line_id','round','trigger_notice'],session_archive_attempted:['archive_id'],session_archive_finished:['archive_id','status','reason'],session_archive_retried:['archive_id','actor'],
  round_session_name_planned:['line_id','round','title','prefs_version','date','role'],controller_session_name_planned:['title','prefs_version','date'],
  delivery_next_requested:['line_id','round','step','actor','reason'],
  dispatch_approval_pinned:['pending_id','fingerprint'],dispatch_approval_invalidated:['pending_id','reason','input','config'],round_approval_linked:['line_id','round','pending_id'],
  round_receipt_planned:['line_id','round','receipt'],
  round_config_verified:['line_id','round','receipt'],
  report_injection_detected:['line_id','round','rule_ids'],
  room_pause_changed:['paused','actor'],
  room_timezone_set:['timezone'],
  controller_protocol_upgraded:['from','to','features','min_writer_version'],
  question_asked:['question_id','n','question','options','recommend','task_id','command_id'],question_answered:['question_id','key','actor','request_id'],
  round_dispatch_unknown:['line_id','round','reason'],
  notice_sending:['notice_id','member_ids'],
  notice_unprepared:['notice_id','member_ids'],
  tasks_enabled:[],task_proposed:['task_id','n','title','note','stages','command_id'],task_revised:['task_id','revision','title','note','stages','command_id'],task_confirmed:['task_id','revision','actor','request_id'],task_declined:['task_id','actor','request_id'],
  task_stage_entered:['task_id','stage_id','previous','actor','reason','command_id','request_id'],task_stage_added:['task_id','stage_id','name','after','command_id'],task_renamed:['task_id','title','actor','request_id'],
  task_done:['task_id','actor','skip_rest','command_id','request_id'],task_dropped:['task_id','actor','reason','command_id','request_id'],task_subagent_unregistered:['call_id','title','stage_id'],
  execution_plan_registered:['revision','definition','command_id'],execution_stage_entered:['phase','previous','command_id'],execution_stage_ready:['phase','hint','line_ids'],
  controller_workspace_ready:['workspace_id'],controller_planned: ['plan'], controller_creation_recovered: ['create_key', 'agent_id', 'reason'],
  controller_close_requested: ['archive'],
  controller_setup_aborted: ['reason'],
  command_accepted: ['command_id', 'fingerprint', 'input', 'caller_checked'], command_completed: ['command_id', 'result'],
  controller_bound: ['agent_id', 'provider', 'source', 'workspace_id', 'system_prompt'], controller_intro_reset: ['reason'], controller_archived: ['agent_id'], controller_turn: ['agent_id', 'turn_id', 'host_text', 'reply_text'], controller_turn_missed: ['agent_id', 'turn_id', 'reason'],
  rules_changed: ['rules', 'changes'], line_created: ['line_id', 'n', 'title', 'workdir', 'tier'],
  round_planned: ['line_id', 'round', 'role', 'config', 'brief', 'text', 'create_key', 'message_id', 'main_digest', 'new_session'], round_workspace: ['line_id', 'round', 'workspace_id', 'owned'], round_creation_recovered: ['line_id', 'round', 'create_key', 'adopted_agent_id', 'reason'],
  round_aborted: ['line_id', 'round', 'agent_id', 'reason'],
  round_started: ['line_id', 'round', 'agent_id', 'epoch'], round_sent: ['line_id', 'round'], round_progress: ['line_id', 'round', 'phase', 'action'],
   round_activity: ['line_id', 'round', 'action', 'observed_at'], round_turn_ended: ['line_id', 'round', 'turn_id', 'elapsed_ms'], round_observation: ['line_id', 'round', 'observed', 'elapsed_ms'], quiet_changed: ['line_id','round','episode','active'], notice_withdrawn:['notice_id','reason'],
  round_checked: ['line_id', 'round', 'checks', 'verdict', 'result_path', 'report', 'elapsed_ms'], round_interrupted: ['line_id', 'round', 'action', 'elapsed_ms'], round_resumed: ['line_id', 'round', 'message_id', 'text', 'epoch'],
  notice_queued: ['notice_id', 'message_id', 'line_id', 'round', 'kind', 'text'], notice_prepared: ['notice_id', 'agent_id', 'text', 'intro_version', 'rules_seq'], notice_delivered: ['notice_id', 'agent_id'], notice_unknown: ['notice_id', 'error'], notice_retry: ['notice_id', 'error'], notice_decided: ['notice_id', 'decision'],
  dispatch_rejected: ['input', 'reason'], dispatch_pending: ['pending_id', 'input', 'config'], dispatch_decided: ['pending_id', 'approved', 'reason'],
  process_ownership: ['line_id', 'round', 'roots', 'children'], stop_requested: ['line_id', 'round'], processes_found: ['line_id', 'round', 'processes'], processes_killed: ['line_id', 'round', 'pids', 'failed'], processes_confirmed_clear: ['line_id', 'round', 'reason'], line_finish_requested: ['line_id', 'commit', 'note', 'archive'], line_archived: ['line_id', 'agent_ids', 'workspace_ids'], line_done: ['line_id'],
} satisfies Record<ControllerEvent['event'], readonly string[]>;
/** Records the daemon writes by watching sessions; they must not count as room edits (B9). */
export const OBSERVATION_EVENTS = new Set(['task_subagent_unregistered','controller_silence_observed', 'controller_activity_observed', 'controller_banner_shown', 'controller_banner_cleared', 'round_activity', 'round_observation', 'quiet_changed', 'process_ownership']);
export interface ControllerRound {
  /** Frozen at dispatch; absent on legacy rounds whose report length was guidance only. */
  reportChars?:number;
  commandId?: string; acceptedAt?: string | null; dispatchProgress?: DispatchProgressFacts;
  /** 0.15: the task stage this round serves. */
  taskStage?: string;
  gitPlanned?:import('./git-facts.ts').GitFacts;gitEnded?:import('./git-facts.ts').GitFacts;
  waiting?:import('./provider-wait.ts').ProviderWait|null;
  sessionName?:{title:string;prefsVersion:number;date:string;role:string};
  approvalPendingId?:string;
  receipt?:DispatchReceipt;
  injectionRules?:string[];
  dispatchUnknown?:string|null;permissionExpired?:boolean;
  requestedTier: string; note: string;
  n: number; role: RoundRole; config: TierRule; brief: string; text: string; createKey: string; messageId: string; mainDigest: string | null; newSession: boolean;
  workspaceId: string | null; ownedWorkspace: boolean; agentId: string | null; epoch: string | null;
  /** 0.13.1: set only when this round's workspace made the host register a brand-new project. */
  createdProjectRoot?: string; projectRemoved?: boolean;
  /** 0.13.2 C05: the host project id recorded with the claim; absent on 0.13.1 records. */
  createdProjectId?: string;
  /** 0.13.2 C04: the round's workspace creation intent (host idempotency key + projects before). */
  workspaceIntent?: { key: string; projectsBefore: string[] | null };
  plannedAt: string; startedAt: string | null; endedAt: string | null; sent: boolean; phase: LinePhase; action: string; actionAt: string; elapsedMs: number; aborted: string | null;
  checks: FactCheck[] | null; verdict: string | null; resultPath: string | null; report: string; processes: ProcessIdentity[]; resume: { messageId: string; text: string; sent: boolean } | null;
  activeSince: string | null; idleSince: string | null; observationActive: boolean; unobserved: boolean; observedSince?: string | null; quietEpisode?: string | null;
  ownership: { roots: ProcessIdentity[]; children: ProcessIdentity[] } | null; processError: string | null;
}
export interface ControllerLine {
  phaseNumber?:number;
  /** 0.15: the task stage the line was opened for; later rounds may serve later stages. */
  taskStage?: string;
  id: string; n: number; title: string; workdir: string; tier: string; rounds: ControllerRound[]; done: boolean;
  finish: { archive: boolean; commit: string | null; note: string } | null; archivedAgents: string[]; archivedWorkspaces: string[];
}
export interface ControllerNotice {
  id: string; messageId: string; lineId: string | null; round: number | null; kind: 'result' | 'interrupted' | 'host' | 'system'; text: string;
  status: 'queued' | 'delivered' | 'unknown' | 'withdrawn'; prepared: { agentId: string; text: string; introVersion: number; rulesSeq: number;memberIds?:string[];messageId?:string } | null; queuedAt: string; deliveredAt: string | null; error: string | null;sending?:boolean;attempted?:boolean;
}
export interface ControllerState {
  questions?:ControllerQuestion[];
  controllerRestarts?:{id:string;agentId:string;turnId:string|null;canceled:boolean;completed:boolean}[];
  silence?:{agentId:string;since:string;status:string;turnId:string|null;lastActivity:string|null;banner:import('./controller-silence.ts').ControllerSilence|null;clearedEpisode?:string};
  archives?:ArchiveIntent[];
  /** 0.13.1: project roots the room created and later removed from the host sidebar. */
  removedProjects?:string[];
  sessionName?:{title:string;prefsVersion:number;date:string};
  paused?:boolean;
  timezone:string;
  lastAutomaticSend:number|null;
  executionPlan:ExecutionPlan|null;
  /** 0.15 任务台. */
  tasks?: ControllerTask[]; tasksRequired?: boolean;
  plan: ControllerPlan | null;
  closeIntent: { archive: boolean } | null;
  setupError: string | null;
  agentId: string | null; provider: string | null; workspaceId: string | null; archived: boolean; introVersion: number; introGiven: number; rulesGiven: number;
  rules: ControllerRules; rulesSeq: number; ruleChanges: { seq: number; changes: string[] }[]; lines: ControllerLine[]; notices: ControllerNotice[];
  pending: { id: string; input: DispatchInput; config: TierRule; acceptedAt?:string|null;receipt?:DispatchReceipt;approvalFingerprint?:string|null;invalidationReason?:string|null;decision: boolean | null; reason: string | null;lineId?:string;batchId?:string;commandId?:string;dispatchError?:string|null }[];
  turns: { seq: number; ts: string; agentId: string; turnId: string; hostText: string; replyText: string }[];
  commands: { id: string; fingerprint: string; acceptedAt?: string; result: ControllerCommandResult | null }[];
}
export function initialControllerState(): ControllerState {
  return {timezone:'Asia/Shanghai',lastAutomaticSend:null,executionPlan:null, plan: null, closeIntent: null, setupError: null, agentId: null, provider: null, workspaceId: null, archived: false, introVersion: 1, introGiven: 0, rulesGiven: 0, rules: defaultControllerRules(), rulesSeq: 0, ruleChanges: [], lines: [], notices: [], pending: [], turns: [], commands: [] };
}
export interface ControllerCreation {fingerprint:string;rules:ControllerRules;plan:ControllerPlan;firstMessage?:string}
export interface ControllerPlan { workspaceIntent?:{path:string;title:string};fingerprint: string; source: 'new' | 'existing'; agentId: string | null; provider: string | null; config: { model: string | null; thinking: string | null; mode: string | null } | null; workspaceId: string; createKey: string; systemPrompt: boolean }
export function controllerLine(s: ControllerState, id: string): ControllerLine | undefined { return s.lines.find(l => l.id === id || String(l.n) === id); }
export function currentRound(l: ControllerLine): ControllerRound | undefined { return l.rounds.at(-1); }
export function isActiveRound(r: ControllerRound | undefined): boolean { return !!r && (['dispatching', 'running', 'permission'].includes(r.phase) || r.processes.length > 0 || !!r.processError); }
export function resolveTier(rules: ControllerRules, name: string, role: RoundRole, fast?:boolean, today = new Date().toISOString().slice(0, 10)): TierRule {
  return resolveTierTrace(rules,name,role,fast,today).config;
}
export function resolveTierTrace(rules:ControllerRules,name:string,role:RoundRole,fast?:boolean,today=new Date().toISOString().slice(0,10)){
  if(!rules.tiers.some(t=>t.name===name||t.alias===name))throw Error(`档位 ${name} 不在任务台设置里；现有档位：${rules.tiers.map(t=>t.name).join('、')||'（无）'}`);
  const chain:{ruleId:string;from:string;to:string}[]=[];const seen = new Set<string>();
  if (role !== 'review') for (;;) {
    if (seen.has(name)) throw Error('临时改派规则形成循环'); seen.add(name);
    const current=rules.tiers.find(t=>t.name===name||t.alias===name);
    const remap = rules.temporary.find(t => t.enabled && t.kind === 'remap' && t.since <= today && (t.from === name||t.from===current?.name||!!current?.alias&&t.from===current.alias));
    if (!remap) break; chain.push({ruleId:remap.id,from:name,to:remap.to!});name = remap.to!;
  }
  const tier = rules.tiers.find(t => t.name === name || t.alias === name);
  if (!tier) throw Error(`档位 ${name} 不在任务台设置里；现有档位：${rules.tiers.map(t=>t.name).join("、")||"（无）"}`);
  return {chain,config:{ ...tier, fast: fast ?? tier.fast, terminal: providerTransport(tier.provider).transport !== 'non-acp' ? false : tier.terminal, independent: role === 'review' || tier.independent }};
}
// 0.18 presets: freeze only explicit overrides, including false, separately from the selected preset.
export function applyTierOverrides(tier:TierRule,input:Pick<DispatchInput,'model'|'thinking'|'fast'>):TierRule{
 const overrides={...(input.model!==undefined?{model:input.model}:{}),...(input.thinking!==undefined?{thinking:input.thinking}:{}),...(input.fast!==undefined?{fast:input.fast}:{})};
 return {...tier,...overrides,...(Object.keys(overrides).length?{overrides}:{})};
}
export function linePhase(l: ControllerLine): LinePhase { return l.done ? 'done' : currentRound(l)?.phase ?? 'dispatching'; }
export function roundElapsed(r: ControllerRound, now = Date.now()): number { return r.elapsedMs + (r.activeSince ? Math.max(0, now - Date.parse(r.activeSince)) : 0); }
/** A manual decision changes projection but never fabricates a daemon receipt. */
function finishNotice(s:ControllerState,notice:ControllerNotice,at:string,accepted:boolean):void{
  notice.status='delivered';notice.deliveredAt=at;notice.error=null;notice.sending=false;
  if(notice.prepared?.agentId===s.agentId){s.introGiven=notice.prepared.introVersion;s.rulesGiven=notice.prepared.rulesSeq;}
  if(notice.kind==='result'&&notice.lineId){const round=controllerLine(s,notice.lineId)?.rounds.find(r=>r.n===notice.round);if(round?.phase==='queued'){round.phase='delivered';round.action=accepted?'结果已送达，待总控看':'主持人确认已送到，待总控看';}}
}
export function reduceController(s: ControllerState, e: RoomEvent): void {
  const line = 'line_id' in e && e.line_id ? controllerLine(s, e.line_id) : undefined;
  const round = line && 'round' in e ? line.rounds.find(r => r.n === e.round) : undefined;
  const notice = 'notice_id' in e ? s.notices.find(n => n.id === e.notice_id) : undefined;
  switch (e.event) {
 case 'session_archive_intended':(s.archives??=[]).push({id:e.archive_id,principle:e.principle,target:e.target,kind:e.kind,lineId:e.line_id,round:e.round,triggerNotice:e.trigger_notice,status:'queued',reason:''});break;
 case 'session_archive_attempted':{const a=s.archives?.find(a=>a.id===e.archive_id);if(a){a.status='sending';a.reason='';}break;}
 case 'session_archive_finished':{const a=s.archives?.find(a=>a.id===e.archive_id);if(a){a.status=e.status;a.reason=e.reason;}break;}
 case 'session_archive_retried':{const a=s.archives?.find(a=>a.id===e.archive_id);if(a){a.status='queued';a.reason='';}break;}
 case 'round_project_created':if(round){round.createdProjectRoot=e.project_root;if(e.project_id)round.createdProjectId=e.project_id;}break;
 case 'project_removed':for(const l of s.lines)for(const r of l.rounds)if(r.createdProjectRoot===e.project_root&&(!e.project_id||!r.createdProjectId||r.createdProjectId===e.project_id))r.projectRemoved=true;if(!(s.removedProjects??=[]).includes(e.project_root))s.removedProjects.push(e.project_root);break;
    case 'controller_silence_observed':s.silence={agentId:e.agent_id,since:e.since,status:e.status,turnId:e.turn_id,lastActivity:s.silence?.agentId===e.agent_id?s.silence.lastActivity:null,banner:null};break;
    case 'controller_activity_observed':if(s.silence?.agentId===e.agent_id)s.silence.lastActivity=e.at;break;
    case 'controller_banner_shown':if(s.silence)s.silence.banner=e.banner;break;
    case 'controller_banner_cleared':if(s.silence){s.silence.banner=null;s.silence.clearedEpisode=e.episode;}break;
    case 'controller_restart_requested':(s.controllerRestarts??=[]).push({id:e.request_id,agentId:e.agent_id,turnId:e.turn_id,canceled:false,completed:false});break;
    case 'controller_restart_canceled':{const r=s.controllerRestarts?.find(r=>r.id===e.request_id);if(r)r.canceled=true;break;}
    case 'controller_restart_completed':{const r=s.controllerRestarts?.find(r=>r.id===e.request_id);if(r)r.completed=true;break;}
    case 'controller_rebound':s.silence=undefined;break;
    case 'round_git_planned':if(round){round.gitPlanned=e.facts;if('main_digest' in e)round.mainDigest=e.main_digest??null;}break;
    case 'round_config_checked':if(round){const progress=round.dispatchProgress??={starts:{}};progress.configCheckedAt=e.ts;progress.configDisplayName=e.display_name??null;round.config={...round.config,thinking:e.thinking,unchecked:e.unchecked,name:e.name};if(round.receipt)round.receipt={...round.receipt,effective:{...round.receipt.effective,thinking:e.thinking,unchecked:e.unchecked,name:e.name}};}break;
    case 'round_step_started':if(round)(round.dispatchProgress??={starts:{}}).starts[e.step]=e.ts;break;
    case 'round_workspace_ready':if(round)(round.dispatchProgress??={starts:{}}).workspaceReadyAt=e.ts;break;
    case 'round_git_checked':if(round)round.gitEnded=e.facts;break;
    case 'round_provider_wait':if(round)round.waiting=e.wait;break;
     case 'pending_receipt_planned':{const p=s.pending.find(p=>p.id===e.pending_id);if(p)p.receipt=e.receipt;break;}
     case 'controller_session_name_planned':s.sessionName={title:e.title,prefsVersion:e.prefs_version,date:e.date};break;
    case 'round_session_name_planned':if(round)round.sessionName={title:e.title,prefsVersion:e.prefs_version,date:e.date,role:e.role};break;
    case 'round_approval_linked':if(round){round.approvalPendingId=e.pending_id;round.acceptedAt=s.pending.find(p=>p.id===e.pending_id)?.acceptedAt??round.acceptedAt??null;}break;
    case 'dispatch_approval_pinned':{const p=s.pending.find(p=>p.id===e.pending_id);if(p){p.approvalFingerprint=e.fingerprint;p.invalidationReason=null;}break;}
    case 'dispatch_approval_invalidated':{const p=s.pending.find(p=>p.id===e.pending_id);if(p){p.decision=null;p.approvalFingerprint=null;p.invalidationReason=e.reason;p.reason='同意后内容改了，请重新确认';p.input=e.input;p.config=e.config;}break;}
    case 'round_receipt_planned':case 'round_config_verified':if(round)round.receipt=e.receipt;break;
    case 'report_injection_detected':if(round)round.injectionRules=e.rule_ids.slice();break;
    case 'room_pause_changed':s.paused=e.paused;break;
    case 'room_timezone_set':s.timezone=e.timezone;break;
    case 'round_dispatch_unknown':if(round)round.dispatchUnknown=e.reason;break;
    case 'execution_plan_registered': s.executionPlan={revision:e.revision,definition:e.definition,active:s.executionPlan?.active??null,completed:s.executionPlan?.completed??[],readyHint:null};break;
    case 'execution_stage_entered': if(s.executionPlan){if(e.previous!==null)s.executionPlan.completed.push(e.previous);s.executionPlan.active=e.phase;s.executionPlan.readyHint=null;}break;
    case 'execution_stage_ready': if(s.executionPlan)s.executionPlan.readyHint=e.hint;break;
    case 'question_asked': (s.questions??=[]).push({id:e.question_id,n:e.n,question:e.question,options:e.options.map(o=>({...o})),recommend:e.recommend,taskId:e.task_id,askedAt:e.ts,answer:null,answeredAt:null});break;
    case 'question_answered': {const q=s.questions?.find(q=>q.id===e.question_id);if(q&&q.answer===null){q.answer=e.key;q.answeredAt=e.ts;}break;}
    case 'tasks_enabled': s.tasksRequired=true; s.tasks??=[]; break;
    case 'task_proposed': (s.tasks??=[]).push(newTask(e.task_id,e.n,e.title,e.note,e.stages,e.ts)); break;
    case 'task_revised': {const t=findTask(s.tasks,e.task_id);if(t){t.revision=e.revision;t.title=e.title;t.note=e.note;t.revisedAt=e.ts;t.stages=e.stages.map(st=>freshStage(st,false));t.nextStage=e.stages.length+1;}break;}
    case 'task_confirmed': {const t=findTask(s.tasks,e.task_id);if(t){t.status='active';t.confirmedAt=e.ts;if(t.stages[0])enterStage(t,t.stages[0].id,e.ts);}break;}
    case 'task_declined': {const t=findTask(s.tasks,e.task_id);if(t)closeTask(t,'declined',e.ts);break;}
    case 'task_stage_entered': {const t=findTask(s.tasks,e.task_id);if(t)enterStage(t,e.stage_id,e.ts);break;}
    case 'task_stage_added': {const t=findTask(s.tasks,e.task_id);if(t){const at=e.after?t.stages.findIndex(st=>st.id===e.after)+1:t.stages.length;t.stages.splice(at<=0?t.stages.length:at,0,freshStage({id:e.stage_id,name:e.name},true));t.nextStage++;}break;}
    case 'task_renamed': {const t=findTask(s.tasks,e.task_id);if(t)t.title=e.title;break;}
    case 'task_done': {const t=findTask(s.tasks,e.task_id);if(t)closeTask(t,'done',e.ts);break;}
    case 'task_dropped': {const t=findTask(s.tasks,e.task_id);if(t)closeTask(t,'dropped',e.ts,e.reason);break;}
    case 'task_subagent_unregistered': {const hit=e.stage_id?findStage(s.tasks,e.stage_id):undefined;if(hit&&!hit.task.unregistered.some(u=>u.callId===e.call_id))hit.task.unregistered.push({callId:e.call_id,title:e.title,at:e.ts,stageId:e.stage_id});break;}
    case 'controller_workspace_ready':if(s.plan)s.plan.workspaceId=e.workspace_id;break;
    case 'controller_planned': s.plan = { ...e.plan, config: e.plan.config ? { ...e.plan.config } : null }; break;
    case 'controller_creation_recovered': if (s.plan) { s.plan.createKey = e.create_key; s.plan.agentId = e.agent_id; } break;
    case 'controller_close_requested': s.closeIntent = { archive: e.archive }; break;
    case 'controller_setup_aborted': s.setupError = e.reason; break;
    case 'command_accepted': s.commands.push({ id: e.command_id, fingerprint: e.fingerprint, acceptedAt: e.ts, result: null }); break;
    case 'command_completed': { const command = s.commands.find(c => c.id === e.command_id); if (command) command.result = e.result; break; }
    case 'controller_bound': s.setupError = null; s.agentId = e.agent_id; s.provider = e.provider; s.workspaceId = e.workspace_id; s.archived = false; s.introVersion++; s.introGiven = e.system_prompt ? s.introVersion : 0; s.rulesGiven = e.system_prompt ? s.rulesSeq : 0; break;
    case 'controller_intro_reset': s.introVersion++; break;
    case 'controller_archived': if (s.agentId === e.agent_id) s.archived = true; break;
    case 'rules_changed': s.rules = e.rules; s.rulesSeq = e.seq; s.ruleChanges.push({ seq: e.seq, changes: e.changes }); break;
    case 'controller_turn': s.turns.push({ seq: e.seq, ts: e.ts, agentId: e.agent_id, turnId: e.turn_id, hostText: e.host_text, replyText: e.reply_text }); break;
    case 'line_created': s.lines.push({ id: e.line_id, n: e.n, title: e.title, workdir: e.workdir, tier: e.tier,...(e.phase_number===undefined?{}:{phaseNumber:e.phase_number}), ...(e.task_stage?{taskStage:e.task_stage}:{}), rounds: [], done: false, finish: null, archivedAgents: [], archivedWorkspaces: [] }); if(e.pending_id){const p=s.pending.find(p=>p.id===e.pending_id);if(p){p.lineId=e.line_id;p.dispatchError=null;}} break;
    case 'round_planned': if (line) line.rounds.push({ ...(e.report_chars===undefined?{}:{reportChars:e.report_chars}), ...(e.task_stage?{taskStage:e.task_stage}:{}),commandId:e.command_id,acceptedAt:s.commands.find(c=>c.id===e.command_id)?.acceptedAt??null,n: e.round, role: e.role, requestedTier: e.requested_tier ?? line.tier, note: e.note ?? '', config: e.config, brief: e.brief, text: e.text, createKey: e.create_key, messageId: e.message_id, mainDigest: e.main_digest, newSession: e.new_session, workspaceId: null, ownedWorkspace: false, agentId: e.reuse_agent_id ?? null, epoch: null, plannedAt: e.ts, startedAt: null, endedAt: null, sent: false, phase: 'dispatching', action: '派出中', actionAt: e.ts, elapsedMs: 0, aborted: null, checks: null, verdict: null, resultPath: null, report: '', processes: [], resume: null, activeSince: null, idleSince: null, observationActive: true, unobserved: false, ownership: null, processError: null }); break;
    case 'round_aborted': if (round) { (round.dispatchProgress??={starts:{}}).abortedAt=e.ts;round.waiting=null; round.aborted = e.reason; round.agentId = e.agent_id; round.elapsedMs = roundElapsed(round, Date.parse(e.ts)); round.activeSince = null; round.phase = 'error'; round.action = `派活中止：${e.reason}`; round.actionAt = e.ts; round.endedAt = e.ts; } break;
    case 'round_workspace': if (round) { round.workspaceId = e.workspace_id; round.ownedWorkspace = e.owned; } break;
    case 'round_workspace_intended': if (round) round.workspaceIntent = { key: e.idempotency_key, projectsBefore: e.projects_before }; break;
    case 'round_creation_recovered': if (round) { round.createKey = e.create_key; if (e.adopted_agent_id) round.agentId = e.adopted_agent_id; } break;
    case 'round_started': if (round) { round.waiting=null; round.dispatchUnknown=null;round.permissionExpired=false; round.agentId = e.agent_id; round.epoch = e.epoch; round.startedAt = e.ts; round.activeSince = e.ts; round.observedSince = e.ts; round.phase = 'running'; round.action = '在回复'; round.actionAt = e.ts; } break;
    case 'round_sent': if (round) { (round.dispatchProgress??={starts:{}}).sentAt??=e.ts;round.dispatchUnknown=null; round.sent = true; if (round.resume) round.resume.sent = true; } break;
    case 'round_progress': if (round) { if(e.phase==='error')(round.dispatchProgress??={starts:{}}).lastError={ts:e.ts,action:e.action};round.phase = e.phase; round.action = e.action; round.actionAt = e.ts; } break;
    case 'round_activity': if (round) { round.waiting=null; round.action = e.action; round.actionAt = e.observed_at; } break;
    case 'round_turn_ended': if (round) { round.waiting=null; round.elapsedMs = e.elapsed_ms; round.activeSince = null; round.endedAt = e.ts; round.idleSince = e.ts; round.action = '回合已结束'; round.actionAt = e.ts; } break;
    case 'round_observation': if (round) { round.elapsedMs = e.elapsed_ms; round.observationActive = e.observed; round.activeSince = e.observed ? e.ts : null; round.observedSince = e.observed ? e.ts : null; if (!e.observed) {round.unobserved = true;round.waiting=null;} } break;
    case 'quiet_changed': if (round) round.quietEpisode = e.active ? e.episode : null; break;
    case 'notice_withdrawn': if (notice) { notice.status = 'withdrawn'; notice.error = e.reason; } break;
    case 'round_checked': if (round) { round.waiting=null; round.checks = e.checks; round.verdict = e.verdict; round.resultPath = e.result_path; round.report = e.report; round.elapsedMs = e.elapsed_ms; round.activeSince = null; round.endedAt ??= e.ts; round.phase = 'queued'; round.action = '结果已核对，等待送达'; round.actionAt = e.ts; } break;
    case 'round_interrupted': if (round) { round.waiting=null; round.permissionExpired=e.permission_expired??false; round.phase = 'interrupted'; round.action = e.action; round.elapsedMs = e.elapsed_ms; round.activeSince = null; round.observationActive = false; round.unobserved = true; round.endedAt = e.ts; } break;
    case 'round_resumed': if (round) { round.waiting=null; round.permissionExpired=false; round.dispatchUnknown=null; round.verdict=null; round.resultPath=null; round.report=''; round.injectionRules=[]; round.action='续接中'; round.actionAt=e.ts; round.resume = { messageId: e.message_id, text: e.text, sent: false }; round.sent = false; round.phase = 'running'; round.epoch = e.epoch; round.endedAt = null; round.idleSince = null; round.activeSince = e.ts; round.observedSince = e.ts; round.observationActive = true; round.checks = null; } break;
    case 'notice_queued': if(s.silence&&['result','interrupted'].includes(e.kind))s.silence.clearedEpisode=undefined;s.notices.push({ id: e.notice_id, messageId: e.message_id, lineId: e.line_id, round: e.round, kind: e.kind, text: e.text, status: 'queued', prepared: null, queuedAt: e.ts, deliveredAt: null, error: null }); break;
    case 'notice_prepared': for(const item of s.notices.filter(n=>(e.member_ids??[e.notice_id]).includes(n.id)))item.prepared={agentId:e.agent_id,text:e.text,introVersion:e.intro_version,rulesSeq:e.rules_seq,...(e.member_ids?{memberIds:e.member_ids,messageId:e.batch_message_id}: {})}; break;
    case 'notice_sending': for(const item of s.notices.filter(n=>e.member_ids.includes(n.id))){item.sending=true;item.attempted=true;}break;
    case 'notice_unprepared': for(const item of s.notices.filter(n=>e.member_ids.includes(n.id)))item.prepared=null;break;
    case 'notice_delivered': for(const item of s.notices.filter(n=>(e.member_ids??[e.notice_id]).includes(n.id)))finishNotice(s,item,e.ts,true);if(e.automatic)s.lastAutomaticSend=e.sent_at??Date.parse(e.ts);break;
    case 'notice_unknown': for(const item of s.notices.filter(n=>(e.member_ids??[e.notice_id]).includes(n.id))){item.status='unknown';item.error=e.error;}break;
    case 'notice_retry': if (notice) notice.error = e.error; break;
    case 'notice_decided': for(const item of s.notices.filter(n=>(e.member_ids??[e.notice_id]).includes(n.id))){item.sending=false;item.error=null;if(e.decision==='retry')item.status='queued';else finishNotice(s,item,e.ts,false);}break;
    case 'dispatch_rejected': if(e.command_id){const p=s.pending.find(p=>p.commandId===e.command_id);if(p)p.dispatchError=e.reason;for(const l of s.lines)for(const r of l.rounds)if(r.commandId===e.command_id)(r.dispatchProgress??={starts:{}}).rejectedAt=e.ts;}break;
    case 'dispatch_pending': s.pending.push({ id: e.pending_id, input: e.input, config: e.config, acceptedAt:s.commands.find(c=>c.id===e.command_id)?.acceptedAt??null, decision: null, reason: null,...(e.batch_id?{batchId:e.batch_id}: {}) }); break;
    case 'dispatch_decided': { const p = s.pending.find(p => p.id === e.pending_id); if (p) { p.decision = e.approved; p.reason = e.reason;p.commandId=e.request_id??undefined; } break; }
    case 'process_ownership': if (round) round.ownership = { roots: e.roots, children: e.children }; break;
    case 'stop_requested': if (round) { round.waiting=null; round.processError = '取消后正在核对残留进程'; round.phase = 'canceled'; round.endedAt = e.ts; round.elapsedMs = roundElapsed(round, Date.parse(e.ts)); round.activeSince = null; } break;
    case 'processes_found': if (round) { round.processes = e.processes; round.processError = e.error ?? null; round.phase = e.processes.length || e.error ? 'canceled' : 'stopped'; } break;
    case 'processes_killed': if (round) { round.processes = round.processes.filter(p => ![...e.pids,...(e.exited??[])].includes(p.pid)); round.action = `已结束 ${e.pids.length} 个进程；已自行退出 ${e.exited?.length??0} 个`; round.actionAt = e.ts; if (!round.processes.length && !round.processError) round.phase = 'stopped'; } break;
    case 'processes_confirmed_clear': if (round) { round.processes = []; round.processError = null; round.phase = 'stopped'; round.action = e.reason; round.actionAt = e.ts; } break;
    case 'line_finish_requested': if (line) line.finish = { archive: e.archive, commit: e.commit, note: e.note }; break;
    case 'line_archived': if (line) { line.archivedAgents.push(...e.agent_ids); line.archivedWorkspaces.push(...e.workspace_ids); } break;
    case 'line_done': if (line) line.done = true; break;
  }
}
export function checkControllerEvent(s: ControllerState, e: RoomEvent, fail: (message: string) => void): void {
  const line = 'line_id' in e && e.line_id ? controllerLine(s, e.line_id) : undefined;
  const round = line && 'round' in e ? line.rounds.find(r => r.n === e.round) : undefined;
  if ('line_id' in e && e.line_id && e.event !== 'line_created' && !line) fail(`引用不存在的任务线 ${e.line_id}`);
  if ('round' in e && e.round !== null && e.event !== 'round_planned' && !round) fail(`引用不存在的轮次 ${e.round}`);
  if ('notice_id' in e && e.event !== 'notice_queued' && !s.notices.some(n => n.id === e.notice_id)) fail('通知必须先排队');
  if('member_ids' in e&&e.member_ids){if(!e.member_ids.length||new Set(e.member_ids).size!==e.member_ids.length||!e.member_ids.includes(e.notice_id))fail('通知批次成员无效');for(const id of e.member_ids)if(!s.notices.some(n=>n.id===id))fail('批次成员必须先排队');}
  switch (e.event) {
    case 'question_asked': {
      const n=(s.questions??[]).reduce((m,q)=>Math.max(m,q.n),0)+1;if(e.n!==n||e.question_id!==`Q${n}`)fail('问题编号必须逐个递增');
      try{questionSpec(e.question,e.options,e.recommend,e.task_id);}catch(error){fail(error instanceof Error?error.message:String(error));}
      if(e.task_id&&!s.tasks?.some(t=>t.id===e.task_id&&['proposed','active'].includes(t.status)))fail('问题必须关联进行中或待确认的任务');break;
    }
    case 'question_answered': {const q=s.questions?.find(q=>q.id===e.question_id);if(!q)fail('问题不存在');else if(q.answer!==null)fail('已经回答过了');else if(!q.options.some(o=>o.key===e.key))fail('选项不存在');if(e.actor!=='host')fail('只有主持人能回答');break;}
    case 'controller_rpc_completed':if(e.reply?.ok!==true||!e.action||!Number.isSafeInteger(e.reply.seq)||Number(e.reply.seq)<1||typeof e.reply.duplicate!=='boolean'||e.reply.error!==null||e.reply.code!==null||!/^[a-f0-9]{64}$/.test(e.fingerprint))fail('命令核实回执无效');break;
    case 'controller_silence_observed':if(e.agent_id!==s.agentId||!Number.isFinite(Date.parse(e.since)))fail('总控观察事实无效');break;
    case 'controller_activity_observed':if(e.agent_id!==s.agentId||!Number.isFinite(Date.parse(e.at)))fail('总控活动事实无效');break;
    case 'controller_banner_shown':if(e.banner.agentId!==s.agentId||!s.silence||!Number.isFinite(Date.parse(e.banner.since)))fail('总控横幅事实无效');break;
    case 'controller_restart_requested':if(e.agent_id!==s.agentId||s.controllerRestarts?.some(r=>r.id===e.request_id))fail('重启目标或编号无效');break;
    case 'controller_restart_canceled':case 'controller_restart_completed':if(!s.controllerRestarts?.some(r=>r.id===e.request_id&&r.agentId===s.agentId&&(e.event!=='controller_restart_completed'||r.canceled)))fail('总控恢复必须有本会话意图和取消依据');break;
    case 'round_git_planned':case 'round_git_checked':if(!e.facts||!['verified','unverified','not-applicable'].includes(e.facts.status)||!Number.isFinite(Date.parse(e.facts.collectedAt))||e.facts.status==='verified'&&(!e.facts.top||!['sha1','sha256'].includes(e.facts.objectFormat??'')||!(e.facts.objectFormat==='sha256'?/^[0-9a-f]{64}$/:/^[0-9a-f]{40}$/).test(e.facts.head??'')||typeof e.facts.dirty!=='boolean'))fail('Git 事实无效');break;
    case 'round_config_checked':if(round?.sent)fail('已送出的轮次不能改配置');break;
    case 'round_step_started':
      if(round?.dispatchProgress?.starts[e.step])fail('同一轮同一步不能重复开始');
      if(round?.sent||round?.dispatchProgress?.sentAt)fail('已送出的轮次不能开始派出步骤');
      if(e.step==='workspace'&&!round?.newSession)fail('复用会话不能开始工作区步骤');
      break;
    case 'round_workspace_ready':if(!round?.newSession||!round.workspaceId||round.dispatchProgress?.workspaceReadyAt)fail('工作区就绪必须对应本轮工作区且只能记录一次');break;
    case 'round_provider_wait':if(e.wait&&(!['quota','retry'].includes(e.wait.kind)||typeof e.wait.source!=='string'||typeof e.wait.detail!=='string'||e.wait.retryAt!==null&&(!Number.isFinite(e.wait.retryAt)||e.wait.retryAt<0)))fail('等待提供方事实无效');break;
    case 'pending_receipt_planned':if(!s.pending.some(p=>p.id===e.pending_id)||!e.receipt||e.receipt.actual!==null)fail('待派回执必须为实际值未知');break;
    case 'session_archive_intended':if(s.archives?.some(a=>a.id===e.archive_id)||e.archive_id!==e.kind+':'+e.target||!['review','implementation','replaced','controller'].includes(e.principle)||!['agent','workspace'].includes(e.kind)||!e.target||e.principle==='controller'&&(e.line_id!==null||e.round!==null)||e.principle!=='controller'&&!round||e.trigger_notice!==null&&!s.notices.some(n=>n.id===e.trigger_notice&&n.status==='delivered'))fail('归档意图或触发依据无效');break;
    case 'session_archive_attempted':if(!s.archives?.some(a=>a.id===e.archive_id&&['queued','deferred'].includes(a.status)))fail('归档执行必须对应待执行意图');break;
    case 'session_archive_finished':if(!s.archives?.some(a=>a.id===e.archive_id)||!['success','failed','unknown','deferred'].includes(e.status)||typeof e.reason!=='string')fail('归档结果无效');break;
    case 'round_workspace_intended':if(!round||round.workspaceId||round.workspaceIntent||!round.newSession||typeof e.idempotency_key!=='string'||!e.idempotency_key||e.idempotency_key.length>512||e.projects_before!==null&&(!Array.isArray(e.projects_before)||e.projects_before.some(r=>typeof r!=='string')))fail('工作区创建意图无效');break;
    case 'round_project_created':if(!round?.ownedWorkspace||!round.workspaceId||typeof e.project_root!=='string'||!e.project_root||round.createdProjectRoot||e.project_id!==undefined&&(typeof e.project_id!=='string'||!e.project_id))fail('只有本轮自建工作区才能登记新项目');break;
    case 'project_removed':if(e.absent!==true&&(typeof e.project_id!=='string'||!e.project_id)||e.project_id!==null&&typeof e.project_id!=='string'||!s.lines.some(l=>l.rounds.some(r=>r.createdProjectRoot===e.project_root&&!r.projectRemoved)))fail('只能移除房间自己登记的新项目');break;
    case 'session_archive_retried':if(e.actor!=='host'||!s.archives?.some(a=>a.id===e.archive_id&&['failed','unknown','deferred'].includes(a.status)))fail('归档重试必须对应待处理意图');break;
    case 'round_receipt_planned':case 'round_config_verified':if(!e.receipt||e.receipt.requested?.tier!==round?.requestedTier||e.event==='round_config_verified'&&!e.receipt.actual)fail('派活配置事实无效');break;
    case 'report_injection_detected':if(!Array.isArray(e.rule_ids)||!e.rule_ids.length||e.rule_ids.some(id=>typeof id!=='string'||!id))fail('回报检查规则编号无效');break;
    case 'room_pause_changed':if(typeof e.paused!=='boolean'||e.actor!=='host')fail('暂停决定无效');break;
    case 'room_timezone_set': try{new Intl.DateTimeFormat('en-GB',{timeZone:e.timezone});}catch{fail('房间时区无效');}break;
    case 'execution_plan_registered': try{parsePlan(e.definition);validatePlanChange(s.executionPlan,e.definition);if(e.revision!==(s.executionPlan?.revision??0)+1)fail('计划 revision 必须递增');}catch(error){fail(String(error));}break;
    case 'execution_stage_entered': if(!s.executionPlan||!Number.isInteger(e.phase)||e.phase<1||e.phase>s.executionPlan.definition.stages.length||e.phase<=(s.executionPlan.active??0)||e.previous!==(s.executionPlan.active??null))fail('阶段只能向前进入');break;
    case 'execution_stage_ready': if(e.phase!==s.executionPlan?.active)fail('阶段提示必须对应当前阶段');break;
    case 'tasks_enabled': if(s.tasksRequired||s.lines.length)fail('任务台只能在建房时启用');break;
    case 'task_proposed': {const n=(s.tasks??[]).reduce((m,t)=>Math.max(m,t.n),0)+1;if(!s.tasksRequired)fail('这个房间没有启用任务台');if(e.n!==n||e.task_id!==`T${n}`||!TASK_ID.test(e.task_id))fail('任务编号必须逐个递增');checkTaskSpec(e.task_id,e.title,e.note,e.stages,fail);break;}
    case 'task_revised': {const t=findTask(s.tasks,e.task_id);if(t?.status!=='proposed')fail('只有待确认的任务能重排阶段');else if(e.revision!==t.revision+1)fail('任务版本必须递增');checkTaskSpec(e.task_id,e.title,e.note,e.stages,fail);break;}
    case 'task_confirmed': {const t=findTask(s.tasks,e.task_id);if(e.actor!=='host'||t?.status!=='proposed'||e.revision!==t.revision)fail('只能由主持人确认待确认任务的最新版本');break;}
    case 'task_declined': {const t=findTask(s.tasks,e.task_id);if(e.actor!=='host'||t?.status!=='proposed')fail('只能由主持人不建待确认的任务');break;}
    case 'task_stage_entered': {const t=findTask(s.tasks,e.task_id),hit=findStage(s.tasks,e.stage_id);
      if(t?.status!=='active'||hit?.task!==t)fail('只能进入进行中任务自己的阶段');
      else{if(e.previous!==t.current||e.stage_id===t.current)fail('阶段推进必须从当前阶段出发、换到别的阶段');if(hit.index<stageIndexOf(t,t.current)&&!e.reason?.trim())fail('往回走要写原因');if(e.actor==='dispatch'&&hit.index<stageIndexOf(t,t.current))fail('派活只能把任务推进到后面的阶段');}
      if(!['controller','host','dispatch'].includes(e.actor))fail('推进者无效');break;}
    case 'task_stage_added': {const t=findTask(s.tasks,e.task_id);if(t?.status!=='active')fail('只能给进行中的任务加阶段');else{if(e.stage_id!==`${t.id}.${t.nextStage}`)fail('新阶段编号必须接着往后编');if(e.after!==null&&!t.stages.some(st=>st.id===e.after))fail('--after 指向的阶段不存在');if(t.stages.length>=20)fail('阶段太多（最多 20 个）');const problem=checkStageNames([e.name]);if(problem)fail(problem);if(t.stages.some(st=>st.name===e.name.trim()))fail('阶段名称不能重复');}break;}
    case 'task_renamed': {const t=findTask(s.tasks,e.task_id);if(e.actor!=='host'||!t||!['proposed','active'].includes(t.status))fail('只能改名待确认或进行中的任务');const problem=checkTitle(e.title);if(problem)fail(problem);break;}
    case 'task_done': {const t=findTask(s.tasks,e.task_id);if(t?.status!=='active')fail('只有进行中的任务能标完成');else if(!isLastStage(t)&&!e.skip_rest)fail('还没到最后一个阶段；确实做完了就加 --skip-rest');break;}
    case 'task_dropped': {const t=findTask(s.tasks,e.task_id);if(!t||!['proposed','active'].includes(t.status))fail('只能放弃待确认或进行中的任务');const problem=checkReason(e.reason,true);if(problem)fail(problem);break;}
    case 'task_subagent_unregistered': if(!e.call_id||e.stage_id!==null&&!STAGE_ID.test(e.stage_id))fail('未登记子智能体事实无效');break;
    case 'command_accepted': if (s.commands.some(c => c.id === e.command_id)) fail('命令编号不能重复受理'); break;
    case 'command_completed': if (!s.commands.some(c => c.id === e.command_id && c.result === null)) fail('命令结果必须对应未完成的命令编号'); break;
    case 'line_created': if (s.lines.some(l => l.id === e.line_id || l.n === e.n)) fail('线号不能重复'); if (!Number.isInteger(e.n) || e.n < 1) fail('线号必须是正整数'); if(e.task_stage!==undefined)checkServedStage(s,e.task_stage,fail); break;
    case 'round_planned': if(e.report_chars!==undefined&&(!Number.isSafeInteger(e.report_chars)||e.report_chars<1))fail('回报长度上限必须是正整数'); if (line && e.round !== (line.rounds.at(-1)?.n ?? 0) + 1) fail('轮次必须逐次递增'); if (line?.done) fail('已完成的任务线不能再派活'); if(e.task_stage!==undefined)checkServedStage(s,e.task_stage,fail);else if(s.tasksRequired)fail('任务台房间派活必须注明任务阶段（--task T3.2）'); break;
    case 'round_started': if (round?.startedAt) fail('同一轮不能重复开始'); break;
    case 'notice_queued': if (s.notices.some(n => n.id === e.notice_id || n.messageId === e.message_id)) fail('通知幂等键不能重复排队'); break;
    case 'notice_delivered': if (s.notices.find(n => n.id === e.notice_id)?.status === 'delivered') fail('同一通知不能重复记为送达'); break;
    case 'processes_killed': for (const pid of e.pids) if (!round?.processes.some(p => p.pid === pid)) fail(`PID ${pid} 未在残留进程里列出`); break;
    case 'processes_confirmed_clear': if (!round || !['canceled', 'stopped'].includes(round.phase)) fail('必须先停止回合再确认无残留'); if (e.reason !== '主持人确认：已自行检查、无残留') fail('必须记录主持人的明确确认'); break;
    case 'controller_session_name_planned':case 'round_session_name_planned':if(!e.title||Array.from(e.title).length>60||!Number.isInteger(e.prefs_version)||e.prefs_version<0||!/^\d{2}-\d{2}$/.test(e.date))fail('冻结会话名字无效');break;
    case 'delivery_next_requested':if(e.actor!=='host'||!['review','rework'].includes(e.step)||typeof e.reason!=='string')fail('交付下一步决定无效');break;
    case 'dispatch_approval_pinned':if(!s.pending.some(p=>p.id===e.pending_id&&p.decision===true)||!/^([a-f0-9]{64})$/.test(e.fingerprint))fail('批准指纹无效');break;
    case 'dispatch_approval_invalidated':if(!s.pending.some(p=>p.id===e.pending_id&&p.decision===true)||e.reason!=='内容已改')fail('作废原因无效');break;
    case 'round_approval_linked':if(!s.pending.some(p=>p.id===e.pending_id))fail('批准关联不存在');break;
    case 'dispatch_decided': if (!s.pending.some(p => p.id === e.pending_id && p.decision === null)) fail('派活决定必须对应未决定的申请'); break;
  }
}
/** 0.15: a task's title, note and stage list as the ledger accepts them; stage ids are 1..n in order. */
function checkTaskSpec(taskId:string,title:string,note:string,stages:TaskStageSpec[],fail:(m:string)=>void):void{
  const problem=checkTitle(title)??checkNote(note)??(Array.isArray(stages)?checkStageNames(stages.map(st=>st.name)):'阶段列表无效');
  if(problem)fail(problem);
  if(Array.isArray(stages)&&stages.some((st,i)=>st.id!==stageIds(taskId,stages.length)[i]))fail('阶段编号必须按顺序从 1 编起');
}
/** 0.15: a dispatch may only serve the current stage of a task in progress. */
function checkServedStage(s:ControllerState,stageId:string,fail:(m:string)=>void):void{
  const hit=findStage(s.tasks,stageId);
  if(!hit||hit.task.status!=='active'||hit.task.current!==hit.stage.id)fail(`派活注明的阶段 ${stageId} 不是进行中任务的当前阶段`);
}
