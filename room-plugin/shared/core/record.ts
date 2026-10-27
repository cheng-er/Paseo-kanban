// Room record format: one JSON object per line in room.jsonl. The JSONL file is the
// only fact record; the state snapshot and room.md are derived from it.
// Pure module: no Paseo, no Node built-ins. See RECORD.md for the field tables.

import { CONTROLLER_FIELDS, type ControllerEvent } from './controller.ts';
export const SCHEMA_VERSION = 1;

/** `room` is the one room of 0.2 (protocol room-1). `discussion` and `implementation` are read-only records of 0.1 and the old 0.2. */
export type TemplateId = 'room' | 'discussion' | 'implementation';
export const ROOM_PROTOCOL = 'room-1';
export type WriteCapability = 'readonly' | 'ask' | 'direct' | 'unknown';
export type ResumeCapability = 'native' | 'rebuild' | 'unknown';
export type UsageSource = 'reported' | 'estimated' | 'unknown';

export interface ParticipantSpec {
  participant_id: string;
  provider: string;
  model: string | null;
  mode: string | null;
  /** 0.8 (R200): thinking strength id; null/absent = provider default. */
  thinking?: string | null;
  /** 0.8 (R202): the model list could not be fetched, so this config was never checked. */
  unchecked?: boolean;
  role: string | null; // designer / executor / verifier for implementation records; null otherwise
  label: string;
  write: WriteCapability;
  resume: ResumeCapability;
  env: Record<string, string>; // from the capability table (e.g. skip user-level config)
  /** room-1: 甲 乙 丙 丁 戊 己, in creation order (§3.11). */
  alias?: string;
}

/** room-1: the recorder session, fixed participant id `recorder` (§3.10). */
export type RecorderSpec = Omit<ParticipantSpec, 'participant_id' | 'role' | 'alias'>;

/** room-1 (§4.2): the executor of one relay — a session of its own, no alias, never asked in the discussion. */
export interface ExecutorSpec extends Omit<ParticipantSpec, 'role' | 'alias'> {
  /** Added for this relay (a provider not chosen from the room's participants). */
  joined: boolean;
  /** 0.7: the relay this session was first created for when it is being reused; null/absent for a new session. */
  reused_from?: string | null;
}

/**
 * 0.10 (R403): the verifier of one dispatch in a session of its own (`relay_started.verifier_session:
 * 'fresh'`) — like an executor it has no alias and never joins the discussion; it is created for this
 * dispatch only and archived when the dispatch ends.
 */
export type VerifierSpec = Omit<ParticipantSpec, 'role' | 'alias'>;

/** 0.10 (R401–R403): the role requirements a package carried as text (not in a system prompt). */
export type RoleRules = 'writer' | 'executor' | 'verifier';

/** room-1 (§4.3): the documents a relay step asks for. */
export type RelayStepKind = 'sheet' | 'execute' | 'verify';
/** relay_started.flow: 'task' is the 0.7 派活 flow; a record without it is a pre-0.7 relay (read-only history). */
export type RelayFlow = 'task';

export interface GuardSettings {
  discussion_turn_ms: number;
  sheet_turn_ms: number;
  implement_turn_ms: number;
  verify_turn_ms: number;
  rework_limit: number;
  token_budget: number;
  /** 0.4.1: per-participant context swap override; absent means derive it from that session's window. */
  context_swap_tokens?: number;
  /** room-1: one batch is one question (R26). */
  ask_limit?: number;
  /** Old records only (discussion template). Read, never written by room-1. */
  discussion_rounds?: number;
}

/** room-1 (§3, §10): character budgets of the delivery algorithm. */
export interface ContextSettings {
  scrub: boolean;
  window_chars: number;
  message_chars: number;
  quote_chars: number;
  package_chars: number;
  summary_chars: number;
  pinned_chars: number;
  files_chars: number;
  /** 0.9 (R232): unseen original text up to this size is caught up whole; beyond it the recorder summarizes the earlier part. Absent on older rooms (default applies). */
  catchup_chars?: number;
}

export type AttachMode = 'auto' | 'quote' | 'none';

/** 0.8 (R200): one session's model / thinking / permission values; null = provider default. */
export interface SessionConfig { model: string | null; thinking: string | null; mode: string | null }

export interface RoomSettings {
  guards: GuardSettings;
  rebuild_max_chars: number;
  required_sheet_sections: string[];
  /** Old records only. */
  critique?: boolean;
  /** room-1. */
  context?: ContextSettings;
  /** room-1: what the composer starts with (advanced settings, R36). */
  default_mode?: AttachMode;
}

/** 0.2 (R16): how a participant session was created, without values. */
export interface UserConfigInfo { skip_user_instructions: boolean; env: string[] }

export interface Artifact { path: string; sha256: string }
export interface Usage {
  tokens: number | null;
  source: UsageSource;
  context_window_used_tokens?: number;
  context_window_max_tokens?: number;
  context_estimated?: boolean;
}
export interface Tools { count: number; files: string[] }
export interface ParseResult { ok: boolean; fields: Record<string, unknown> }

export interface CodeState {
  kind: 'git' | 'files' | 'missing';
  head?: string | null;
  porcelain?: string[];
  porcelain_sha256?: string;
  diff_sha256?: string;
  files?: Artifact[];
  error?: string;
  /** 0.2 (R14): the scan hit its file limit, so this state describes only part of the project. */
  truncated?: boolean;
  /** 0.2 (R14): files that could not be read; their digest is not part of the comparison. */
  unreadable?: number;
  /**
   * 0.6.1 (R95): commits between the caller's base head and this capture's HEAD, collected only
   * when a base was supplied and the head moved. `changes: null` means the history walk failed.
   */
  committed?: { base: string | null; changes: { path: string; change: 'added' | 'removed' | 'modified' }[] | null; error: string | null };
}

export interface PinRef { pin_id: string; version: number }

/** room-1 (§3.4): what one dispatch delivered. Only dispatches Paseo accepted count. */
export interface DispatchContext {
  /** `relay`: a verification package — constraints only, no conversation (§4.3). */
  mode: AttachMode | 'rebuild' | 'relay';
  pins: PinRef[];
  pin_changes: { pin_id: string; change: 'revoked' | 'replaced'; version: number }[];
  summary: { summary_id: string; revision: number; through_seq: number } | null;
  summary_correction_from: number | null;
  raw: { seq: number; excerpt: [number, number] | null }[];
  quote: { seq: number; excerpt: [number, number] | null }[];
  omitted: number[];
  chars: number;
  /**
   * 0.9 (R231): this package opened the session generation — the room line, every constraint in
   * `pins`, and the rules unless the session already has them as its system prompt (R239).
   */
  intro?: { rules: boolean; pins: PinRef[] } | null;
  /** 0.9 (R231): the focus_changed line whose focus this package carried (in the intro or as a change). */
  focus_seq?: number | null;
  /**
   * 0.10 (R401–R403): this package carried the requirements of that role as text — counted once per
   * session. Absent when the requirements are in the session's system prompt or were given before.
   */
  role_rules?: RoleRules | null;
  /** 0.10 (R405): the project instruction files this package pointed at (or inlined), as paths. */
  project_docs?: string[];
  /** 0.10 (R406): the 项目简报 version this rebuild package was organized from. */
  brief?: { version: number } | null;
}

/** room-1 (§3.10): what a recorder dispatch was asked to summarize. */
export interface CompactInfo {
  from_seq: number;
  to_seq: number;
  input_seqs: number[];
  input_sha256: string;
  base_revision: number | null;
  batch_id: string | null;
  purpose: 'batch' | 'manual' | 'finish' | 'relay' | 'context_swap';
  /** Only a context-swap compact names the participant waiting for the result. */
  participant_id?: string;
}

interface Base {
  schema_version: number;
  event_version?: number;
  seq: number;
  ts: string;
  room_id: string;
  event: string;
  stage_run_id?: string | null;
  participant_id?: string | null;
  agent_id?: string | null;
  request_id?: string | null;
  /** room-1 (§4.4): the relay a line belongs to. */
  relay_id?: string | null;
  /**
   * 0.7.1-r1 (R144): provenance tag on lines the repair writes for a record an earlier version
   * left unsafe — including the ones appended after room_closed to finish a close it skipped.
   */
  recovery?: '0.7.1-r1';
}

export type RoomEvent = Base & (
  | ControllerEvent
  | {event:'rpc_completed';request_id:string;action:string;fingerprint:string;reply:Record<string,unknown>}
  | { event: 'room_created'; kind?: 'controller';controller_creation?:import('./controller.ts').ControllerCreation; template: TemplateId; template_version: number; prompt_version: number; short_name: string; project_dir: string; record_dir: string; participants: ParticipantSpec[]; settings: RoomSettings; plugin_version: string; protocol?: string; recorder?: RecorderSpec }
  | { event: 'stage_entered'; stage: string; reason: string }
  // 0.9 (R230): `consult` marks 「问问另一家」 — one recipient, the current target unchanged;
  // `fill` is the host's choice for recipients with unseen entries (fill = auto, blind = none).
  | { event: 'host_message'; kind: 'task' | 'cc' | 'implement'; to: string[]; text: string; attachments: string[]; mentions?: string[]; consult?: boolean; fill?: 'fill' | 'blind' }
  // 0.9 (R239): `system_prompt` = the session was created with the talker rules as its system prompt; version only, never the text.
  | { event: 'participant_created'; provider: string; model: string | null; mode: string | null; thinking?: string | null; title: string; user_config?: UserConfigInfo; role?: string; reason?: string; system_prompt?: { version: string } }
  // 0.9 (R233): the participant a message without an explicit recipient goes to; 'all' = everyone.
  | { event: 'target_changed'; target: string }
  // 0.9 (R234): entries the host chose never to send to this participant; folded as already given.
  | { event: 'entries_withheld'; seqs: number[] }
  // 0.9 (R238): a turn the host ran in the participant's native session, read back when it ended.
  // §9.3: `usage` is the session's context usage when the turn ended (from its snapshot); folded like a room turn's.
  // §9.7: `claim_seq` = the handover_claimed line it answers; one native line per claim.
  | { event: 'native_turn'; turn_id: string | null; host_text: string; reply_text: string; files?: string[]; usage?: { context_window_used_tokens?: number; context_window_max_tokens?: number }; claim_seq?: number }
  // 0.9 (R238): a native turn that could not be read back — the room says so and does not retry.
  | { event: 'native_turn_missed'; turn_id: string | null; reason: string; claim_seq?: number }
  // 0.9 (§9.1): the participant's CLI compacted its own history — seen as a completed `compaction`
  // item on its timeline (source timeline, deduplicated by agent_id + timeline_seq), or, when that
  // range could not be read, as a 40% drop of reported usage (source usage_drop). The next package re-opens.
  | { event: 'context_compacted'; trigger: 'auto' | 'manual' | null; pre_tokens?: number; timeline_seq?: number; source: 'timeline' | 'usage_drop' }
  // 0.9 (R236): the session crossed its context threshold; a stop for this participant only.
  | { event: 'context_swap_suggested'; used_tokens: number; max_tokens: number | null; threshold: number; estimated?: boolean }
  // 0.8 (R200/R203): the host changed a participant's expected config — intent only, the session
  // is aligned right before its next message. `unchecked` marks a change the model list could
  // not verify (§8: allowed, never cached).
  | { event: 'participant_config_changed'; model: string | null; thinking: string | null; mode: string | null; previous: SessionConfig; unchecked?: boolean }
  // 0.8 (R200/R203): the live session was aligned to the expected config (applyAgentConfig or the
  // model → thinking → mode fallback). `notice` is Paseo's provider notice, if any; `caps` is the
  // write/resume behavior the new mode implies (capability table, computed by the engine).
  | { event: 'participant_config_applied'; model: string | null; thinking: string | null; mode: string | null; notice: { type: string; message: string } | null; caps?: { write: WriteCapability; resume: ResumeCapability } }
  // 0.8 (R206): sessions the room archived — all of them after room_closed (reason room_closed),
  // or one removed participant's (reason participant_removed). `failed` lists ids that did not archive.
  // 0.10 (R403/R404): `recorder_done` — the recorder session of one summary, archived once it wrote
  // (or failed); `relay_done` — a dispatch's own verifier session, archived once the dispatch ended.
  | { event: 'sessions_archived'; agent_ids: string[]; reason: ArchiveReason; failed?: { agent_id: string; error: string }[] | null }
  // 0.10 (R406): 项目简报.md was (re)written from the record — the file first, then this line.
  | { event: 'brief_written'; version: number; path: string; sha256: string; pins: PinRef[]; summary_revision: number | null; opening_seq: number | null }
  // 0.10 (R407): the host asked to give this participant its opening again (room line, constraints).
  | { event: 'intro_regive_requested' }
  | { event: 'dispatch_queued'; messageId: string; kind: DispatchKind; delivery: 'default'; round: number | null; counts_round: boolean; text: string; cc_seqs: number[]; provider: string; model: string | null; mode: string | null; thinking?: string | null; template_version: number; prompt_version: number; supersedes?: string | null; digest?: Record<string, unknown> | null; batch_id?: string | null; context?: DispatchContext | null; compact?: CompactInfo | null; relay_step?: RelayStepKind | null; snapshot?: { cutoff_seq: number; summary_revision: number | null } | null }
  | { event: 'delivered'; messageId: string; cc_seq: number; delivery_state: 'accepted' }
  | { event: 'dispatch_accepted'; messageId: string; delivery_state: 'accepted' }
  | { event: 'dispatch_unknown'; messageId: string; error: string }
  | { event: 'dispatch_resent'; messageId: string; reason: string }
  | { event: 'dispatch_confirmed'; messageId: string }
  | { event: 'dispatch_superseded'; messageId: string; reason: string }
  | { event: 'turn_started'; messageId: string | null; turnId: string | null }
  | { event: 'permission_waiting'; permission_id: string; name: string; kind: string; title: string | null }
  | { event: 'permission_resolved'; permission_id: string }
  | { event: 'turn_completed'; messageId: string; text: string; tools: Tools; parse: ParseResult; usage: Usage; run_ms: number; wait_ms: number }
  | { event: 'turn_failed'; messageId: string; error: string; run_ms: number; wait_ms: number }
  | { event: 'turn_canceled'; messageId: string; reason: string; run_ms: number; wait_ms: number }
  | { event: 'skipped'; messageId: string; reason: string }
  | { event: 'participant_closed'; observed: string }
  | { event: 'participant_rebuilt'; old_agent_id: string | null; new_agent_id: string; messages: number; omitted: number; chars: number; reason?: string }
  | { event: 'participant_rotated'; old_agent_id: string; new_agent_id: string; reason: 'context_window'; used_tokens: number; estimated: boolean; summary_version: number }
  | { event: 'participant_removed'; reason: string }
  | { event: 'interrupt_requested'; messageId: string | null; reason: string; error: string | null }
  | { event: 'interrupt_confirmed' }
  | { event: 'rounds_extended'; from: number; to: number; note: string }
  | { event: 'gate_confirmed'; gate: GateId; version: number | null; artifacts: Artifact[]; approved_version: number | null; ack_missing_sections: string[]; note: string; outcome?: 'accepted' | 'accepted_with_defects' }
  | { event: 'gate_rejected'; gate: GateId; version: number | null; note: string }
  | { event: 'handover_claimed'; turnId: string | null; messageId: string | null }
  | { event: 'auto_resumed'; cause: string }
  | { event: 'stop'; reason: StopReason; message: string; detail: Record<string, unknown> }
  | { event: 'stop_cleared'; reason: StopReason; action: string; stop_seq?: number }
  | { event: 'artifact_written'; kind: ArtifactKind; version: number | null; artifacts: Artifact[]; sheet_version: number | null; missing_sections: string[]; source_seq: number; origin?: 'file_edit'; text?: string }
  | { event: 'code_state'; phase: 'delivery' | 'execute_before' | 'verify_before' | 'verify_after'; state: CodeState; round: number }
  | { event: 'anonymized'; order: Record<string, string> }
  | { event: 'verdict'; choice: 'proposal' | 'merge' | 'export'; proposal: string | null; note: string }
  | { event: 'lock_waiting'; project_key: string; holder_room_id: string; holder_name: string }
  | { event: 'lock_acquired'; project_key: string }
  | { event: 'lock_released'; project_key: string }
  | { event: 'room_closed'; outcome: 'accepted' | 'accepted_with_defects' | 'abandoned' | 'finished'; sessions?: 'archived' | 'kept' }
  | { event: 'room_reopened'; note: string; previous_outcome: 'finished' | 'abandoned'; request_id: string }
  // room-1
  | { event: 'batch_opened'; batch_id: string; host_message_seq: number; to: string[]; mode: AttachMode; quote_seqs: number[] }
  | { event: 'batch_frozen'; batch_id: string; cutoff_seq: number; summary: { summary_id: string; revision: number } | null; pins: PinRef[] }
  | { event: 'batch_withdrawn'; batch_id: string; reason?: 'host' | 'package_over_budget' | 'summary_over_budget' }
  | { event: 'pin_changed'; pin_id: string; action: 'pin' | 'unpin' | 'replace'; source_seq: number; replaces: string | null }
  | { event: 'summary_revision'; summary_id: string; revision: number; through_seq: number; text: string; author: 'recorder' | 'host'; reason: 'extend' | 'correct'; note: string; input_seqs: number[]; input_sha256: string; doubt?: string | null }
  | { event: 'summary_failed'; reason: string; from_seq: number; to_seq: number; input_sha256: string; batch_id?: string | null; purpose?: CompactInfo['purpose']; detail?: string | null }
  | { event: 'limit_raised'; guard: 'ask_limit' | 'token_budget' | 'context_swap_tokens'; from: number; to: number; note: string }
  | { event: 'focus_changed'; text: string }
  | { event: 'final_marked'; reply_seq: number; final_version: number }
  | { event: 'final_unmarked'; reply_seq: number; final_version: number }
  | { event: 'finish_requested'; note: string; final_summary: boolean; sessions?: 'archive' | 'keep' }
  // 0.7.1-r1 (R141): the abandon intent is durable like the finish one — the room closes only
  // after every related turn is confirmed stopped, and a restart replays it from this line.
  | { event: 'abandon_requested'; note: string; sessions?: 'archive' | 'keep' }
  | { event: 'conclusion_exported'; path: string; sha256: string; replaced?: boolean }
  | { event: 'conclusion_export_failed'; path: string; error: string }
  // room-1 relay (§4). 0.7: `flow: 'task'` is the one-shot 派活 — `writer` may be null (the
  // task-description step is skipped), `host_seq` points at the implement host message,
  // `quote_seqs` lists the conversation entries the host quoted, `executor.reused_from` names
  // the closed relay whose session is reused. All new fields are optional so old records load.
  // 0.10 (R403): `verifier_session` — 'fresh' = the verifier is a session of this dispatch, described by
  // `verifier_spec` (its id is `verifier`); absent or 'participant' = a discussion participant verifies.
  | { event: 'relay_started'; relay_id: string; n: number; basis: { reply_seq: number; final_version: number } | null; writer: string | null; executor: ExecutorSpec; verifier: string; note: string; sheet_sections: string[]; flow?: RelayFlow; host_seq?: number; quote_seqs?: number[]; verifier_session?: 'fresh' | 'participant'; verifier_spec?: VerifierSpec }
  // 0.7 r1 (R128): a `closed` node may carry the outcome/reason/verdict of the relay_closed it
  // precedes, so a crash between the two writes can be finished with the same result on reload.
  | { event: 'relay_node'; relay_id: string; node: 'sheet_confirmed' | 'verified' | 'closed'; text: string; outcome?: 'accepted' | 'accepted_with_defects' | 'ended' | 'completed' | 'failed' | 'interrupted'; reason?: string; verdict?: { passed: boolean | null; failures: number } | null }
  // 0.7 outcomes: completed / failed / interrupted / ended, with the verifier's verdict and a
  // one-line reason. Pre-0.7 records carry accepted / accepted_with_defects / ended.
  | { event: 'relay_closed'; relay_id: string; outcome: 'accepted' | 'accepted_with_defects' | 'ended' | 'completed' | 'failed' | 'interrupted'; note?: string; verdict?: { passed: boolean | null; failures: number } | null; reason?: string }
);

export type EventName = RoomEvent['event'];
export type ArchiveReason = 'room_closed' | 'participant_removed' | 'recorder_done' | 'relay_done';
export type DispatchKind = 'say' | 'compact' | 'rebuild' | 'task' | 'critique' | 'summary' | 'followup' | 'sheet' | 'execute' | 'verify' | 'resubmit';
export type GateId = 'sheet' | 'verify' | 'verdict' | 'close';
export type ArtifactKind = 'sheet' | 'delivery' | 'verify_report' | 'conclusion';
export type StopReason =
  | 'collected' | 'round_limit' | 'token_limit' | 'turn_timeout' | 'turn_failed' | 'gate' | 'outcome_unknown'
  | 'key_conflict' | 'interrupted' | 'handover' | 'lock_wait' | 'missing_block' | 'sheet_changed' | 'delivery_mismatch' | 'sheet_text_mismatch'
  | 'reopen_failed' | 'participant_removed' | 'project_missing' | 'restart_canceled' | 'send_failed' | 'rework_limit'
  | 'ask_limit' | 'summary_failed' | 'summary_over_budget' | 'package_over_budget' | 'legacy_room'
  | 'context_swap_failed' | 'reopened_abandoned' | 'stop_unconfirmed' | 'config_apply_failed'
  // 0.10 r1: 项目简报.md could not be written (a notice, cleared by the write that succeeds, W1).
  | 'brief_failed'
  // 0.10 r1 (W3): a session could not be created three times in a row for one dispatch; 重试 clears it.
  | 'create_failed'
  // 0.9 (R236): folded from context_swap_suggested (not a `stop` line); stop_cleared answers it.
  | 'context_swap_suggested';

export const EVENT_NAMES: readonly EventName[] = ['rpc_completed',
  ...Object.keys(CONTROLLER_FIELDS) as ControllerEvent['event'][],
  'room_created', 'stage_entered', 'host_message', 'participant_created', 'dispatch_queued', 'delivered', 'dispatch_accepted',
  'dispatch_unknown', 'dispatch_resent', 'dispatch_confirmed', 'dispatch_superseded', 'turn_started', 'permission_waiting', 'permission_resolved',
  'turn_completed', 'turn_failed', 'turn_canceled', 'skipped', 'participant_closed', 'participant_rebuilt', 'participant_rotated', 'participant_removed',
  'interrupt_requested', 'interrupt_confirmed', 'rounds_extended', 'gate_confirmed', 'gate_rejected', 'handover_claimed', 'auto_resumed', 'stop',
  'participant_config_changed', 'participant_config_applied', 'sessions_archived',
  'target_changed', 'entries_withheld', 'native_turn', 'native_turn_missed', 'context_swap_suggested', 'context_compacted',
  'stop_cleared', 'artifact_written', 'code_state', 'anonymized', 'verdict', 'lock_waiting', 'lock_acquired', 'lock_released', 'room_closed', 'room_reopened',
  'batch_opened', 'batch_frozen', 'batch_withdrawn', 'pin_changed', 'summary_revision', 'summary_failed', 'limit_raised', 'focus_changed',
  'final_marked', 'final_unmarked', 'finish_requested', 'abandon_requested', 'conclusion_exported', 'conclusion_export_failed', 'relay_started', 'relay_node', 'relay_closed',
  'brief_written', 'intro_regive_requested',
];

// Fields every event of a type must carry, beyond the common ones. validate-record.mjs and the unit tests use this table.
export const REQUIRED_FIELDS: Record<EventName, readonly string[]> = {rpc_completed:['request_id','action','fingerprint','reply'],
  ...CONTROLLER_FIELDS,
  room_created: ['template', 'template_version', 'prompt_version', 'short_name', 'project_dir', 'record_dir', 'participants', 'settings', 'plugin_version'],
  stage_entered: ['stage', 'reason', 'stage_run_id'],
  host_message: ['kind', 'to', 'text', 'attachments'],
  participant_created: ['participant_id', 'agent_id', 'provider', 'model', 'mode', 'title'],
  dispatch_queued: ['participant_id', 'messageId', 'kind', 'delivery', 'round', 'counts_round', 'text', 'cc_seqs', 'provider', 'model', 'mode', 'template_version', 'prompt_version'],
  delivered: ['participant_id', 'messageId', 'cc_seq', 'delivery_state'],
  dispatch_accepted: ['participant_id', 'messageId', 'delivery_state'],
  dispatch_unknown: ['participant_id', 'messageId', 'error'],
  dispatch_resent: ['participant_id', 'messageId', 'reason'],
  dispatch_confirmed: ['participant_id', 'messageId'],
  dispatch_superseded: ['participant_id', 'messageId', 'reason'],
  turn_started: ['participant_id', 'messageId', 'turnId'],
  permission_waiting: ['participant_id', 'permission_id', 'name', 'kind', 'title'],
  permission_resolved: ['participant_id', 'permission_id'],
  turn_completed: ['participant_id', 'messageId', 'text', 'tools', 'parse', 'usage', 'run_ms', 'wait_ms'],
  turn_failed: ['participant_id', 'messageId', 'error', 'run_ms', 'wait_ms'],
  turn_canceled: ['participant_id', 'messageId', 'reason', 'run_ms', 'wait_ms'],
  skipped: ['participant_id', 'messageId', 'reason'],
  participant_closed: ['participant_id', 'observed'],
  participant_rebuilt: ['participant_id', 'old_agent_id', 'new_agent_id', 'messages', 'omitted', 'chars'],
  participant_rotated: ['participant_id', 'old_agent_id', 'new_agent_id', 'reason', 'used_tokens', 'estimated', 'summary_version'],
  participant_removed: ['participant_id', 'reason'],
  interrupt_requested: ['participant_id', 'messageId', 'reason', 'error'],
  interrupt_confirmed: [],
  participant_config_changed: ['participant_id', 'model', 'thinking', 'mode', 'previous', 'request_id'],
  participant_config_applied: ['participant_id', 'agent_id', 'model', 'thinking', 'mode', 'notice'],
  sessions_archived: ['agent_ids', 'reason'],
  target_changed: ['target', 'request_id'],
  entries_withheld: ['participant_id', 'seqs', 'request_id'],
  native_turn: ['participant_id', 'agent_id', 'turn_id', 'host_text', 'reply_text'],
  native_turn_missed: ['participant_id', 'turn_id', 'reason'],
  context_swap_suggested: ['participant_id', 'used_tokens', 'max_tokens', 'threshold'],
  context_compacted: ['participant_id', 'agent_id', 'trigger', 'source'],
  rounds_extended: ['from', 'to', 'note'],
  gate_confirmed: ['gate', 'version', 'artifacts', 'approved_version', 'ack_missing_sections', 'note'],
  gate_rejected: ['gate', 'version', 'note'],
  handover_claimed: ['participant_id', 'turnId', 'messageId'],
  auto_resumed: ['cause'],
  stop: ['reason', 'message', 'detail'],
  stop_cleared: ['reason', 'action'],
  artifact_written: ['kind', 'version', 'artifacts', 'sheet_version', 'missing_sections', 'source_seq'],
  code_state: ['phase', 'state', 'round'],
  anonymized: ['order'],
  verdict: ['choice', 'proposal', 'note'],
  lock_waiting: ['project_key', 'holder_room_id', 'holder_name'],
  lock_acquired: ['project_key'],
  lock_released: ['project_key'],
  room_closed: ['outcome'],
  room_reopened: ['note', 'previous_outcome', 'request_id'],
  batch_opened: ['batch_id', 'host_message_seq', 'to', 'mode', 'quote_seqs'],
  batch_frozen: ['batch_id', 'cutoff_seq', 'summary', 'pins'],
  batch_withdrawn: ['batch_id'],
  pin_changed: ['pin_id', 'action', 'source_seq', 'replaces'],
  summary_revision: ['summary_id', 'revision', 'through_seq', 'text', 'author', 'reason', 'note', 'input_seqs', 'input_sha256'],
  summary_failed: ['reason', 'from_seq', 'to_seq', 'input_sha256'],
  limit_raised: ['guard', 'from', 'to', 'note'],
  focus_changed: ['text'],
  final_marked: ['reply_seq', 'final_version'],
  final_unmarked: ['reply_seq', 'final_version'],
  finish_requested: ['note', 'final_summary'],
  abandon_requested: ['note'],
  conclusion_exported: ['path', 'sha256'],
  conclusion_export_failed: ['path', 'error'],
  relay_started: ['relay_id', 'n', 'basis', 'writer', 'executor', 'verifier', 'note', 'sheet_sections'],
  relay_node: ['relay_id', 'node', 'text'],
  relay_closed: ['relay_id', 'outcome'],
  brief_written: ['version', 'path', 'sha256', 'pins', 'summary_revision', 'opening_seq'],
  intro_regive_requested: ['participant_id', 'request_id'],
};

export type EventDraft = { [K in RoomEvent as K['event']]: Omit<Extract<RoomEvent, { event: K['event'] }>, 'schema_version' | 'seq' | 'ts' | 'room_id'> }[EventName];

/** Builds the next line from a draft. seq is assigned by the caller's store (last_seq + 1). */
export function finalizeEvent(draft: EventDraft, roomId: string, seq: number, ts: string): RoomEvent {
  return { schema_version: SCHEMA_VERSION, seq, ts, room_id: roomId, ...draft } as RoomEvent;
}

export function messageIdFor(roomId: string, seq: number): string {
  return `dr-${roomId.replace(/-/g, '').slice(0, 8)}-${seq}`;
}

export function isPluginMessageId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith('dr-');
}

/** Serializes with a stable key order so room.md regeneration and hashes are reproducible. */
export function encodeEvent(event: RoomEvent): string {
  return JSON.stringify(event);
}

export function decodeLines(text: string): { events: RoomEvent[]; errors: string[] } {
  const events: RoomEvent[] = [];
  const errors: string[] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    try { events.push(JSON.parse(line) as RoomEvent); } catch (error) { errors.push(`line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`); }
  });
  return { events, errors };
}

/** A record written by the one-room protocol. Everything else is an old record and read only (R4). */
export function isRoomProtocol(created: { template: string; protocol?: string }): boolean {
  return created.template === 'room' && created.protocol === ROOM_PROTOCOL;
}
