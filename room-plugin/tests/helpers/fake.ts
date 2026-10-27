// In-memory stand-in for the daemon, faithful to the behaviours the engine relies on:
// messageId dedupe (same text: no-op; different text: key conflict), idempotent
// creation, waitForFinish statuses, closed sessions that only reopen on send, and
// timelines that are only read through readReply.
import fs from 'node:fs';
import path from 'node:path';
import type { AgentBrief, AgentObserver, CreateInput, ReplyRead, ControllerAdapter, TurnRead, WaitResult } from '../../server/adapter/paseo.ts';
import { SendError } from '../../server/adapter/paseo.ts';
import type { RawModelList } from '../../shared/core/models.ts';
import type { SessionConfig } from '../../shared/core/record.ts';

export interface Turn {
  reply?: string; partial?: string; delayMs?: number; gate?: Promise<void>; permission?: { name: string; title?: string }; error?: string;
  usage?: number | null | { inputTokens?: number; outputTokens?: number; contextWindowUsedTokens?: number; contextWindowMaxTokens?: number }; writeFile?: string;
  /** 0.9 (§9.1): the CLI compacts inside this turn (Claude's shape: a normal turn, with preTokens). */
  compaction?: { trigger: 'auto' | 'manual'; preTokens?: number };
}
/** A timeline item as the fake keeps it; `seq` is its 1-based position, like Paseo's seqStart. */
export interface FakeItem { type: string; text?: string; messageId?: string; callId?: string; detail?: Record<string, unknown>; status?: string; trigger?: string; preTokens?: number; turnId?: string | null }
export type Responder = (agent: FakeAgent, text: string, messageId: string) => Turn;

export interface FakeAgent {
  id: string; provider: string; mode: string | null; thinking: string | null; model: string | null; title: string; cwd: string; env: Record<string, string>;
  status: AgentBrief['status']; archivedAt: string | null;
  timeline: FakeItem[];
  pending: { id: string; name: string; kind: string; title: string | null }[];
  lastUsage: { inputTokens?: number; outputTokens?: number; contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null;
  turnError: string | null;
  sends: string[];
  /** 0.9 (R239): what createAgent passed as the system prompt. */
  systemPrompt: string | null;
  workspaceId?: string; labels?: Record<string, string>; fast?: boolean; terminal?: boolean;
}

let counter = 0;
const UNIT_ROOT = 'D:\\work\\_room-test\\unit';
const deleteAtExit = new Set<string>();
let deleteHook = false;

/** 0.13.2 C10: the exit cleanup may not hold the test process for minutes. */
export const CLEANUP_TIMEOUT_MS = 20_000;
/** Paths that already existed before this process started belong to someone else. */
const PROCESS_STARTED_MS = Date.now() - process.uptime() * 1000;
const cleanupNote = (text: string) => { try { process.stderr.write(`[room-test cleanup ${process.pid}] ${text}\n`); } catch { /* stderr closed */ } };

/** Whether a registered path was created by this process: under the unit root and born after the process started. */
export function ownedTestPath(absolute: string): boolean {
  const rel = path.relative(UNIT_ROOT, absolute);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  try { return fs.lstatSync(absolute).birthtimeMs >= PROCESS_STARTED_MS; } catch { return false; }
}

/**
 * Delete a test process's temporary paths when its handles are closed.
 * Only paths this process created are deleted; the work is bounded by CLEANUP_TIMEOUT_MS
 * (ROOM_TEST_CLEANUP_TIMEOUT_MS overrides it), and timeouts, failures and skipped paths are printed.
 * Since 10-11: deleted directly, no longer through the Recycle Bin (that took over 20 s per run and the
 * timed-out runs left thousands of directories behind).
 */
export function cleanupTestPaths(...targets: string[]): void {
  for (const target of targets) deleteAtExit.add(path.resolve(target));
  if (deleteHook) return;
  deleteHook = true;
  process.once('exit', () => {
    const owned: string[] = [];
    for (const p of deleteAtExit) {
      if (!fs.existsSync(p)) continue;
      if (ownedTestPath(p)) owned.push(p); else cleanupNote(`skipped (not created by this process): ${p}`);
    }
    if (!owned.length) return;
    const raw = process.env.ROOM_TEST_CLEANUP_TIMEOUT_MS;
    const timeout = raw && Number.isFinite(Number(raw)) ? Number(raw) : CLEANUP_TIMEOUT_MS;
    const started = Date.now(), failed: string[] = [];
    for (const [i, p] of owned.entries()) {
      if (Date.now() - started >= timeout) { cleanupNote(`timed out after ${timeout} ms; ${owned.length - i} path(s) left under ${UNIT_ROOT}`); break; }
      try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
      catch (error) { failed.push(`failed: ${p} : ${(error as Error).message}`); }
    }
    if (failed.length) cleanupNote(`${failed.length} path(s) failed after ${Date.now() - started} ms\n${failed.join('\n')}`);
  });
}

export class FakeDaemon implements ControllerAdapter {
  async assertProvider(provider: string) { if (!this.modelLists[provider]) throw Error(`提供方 ${provider} 不存在或未启用`); }
  async providerOptions() { return Object.keys(this.modelLists).map(id => ({id,modes:[{id:id==='claude'?'bypassPermissions':id==='codex'?'full-access':'bypass',label:'Test permissions',planning:false}]})); }
  processes = new Map<number, import('../../shared/core/controller.ts').ProcessIdentity>();
  killed: number[] = [];
  cancelWaits: number[] = [];
  async captureProcesses(id: string, _cwd: string, previous: import('../../server/adapter/paseo.ts').ProcessOwnership | null) { return { roots: previous?.roots ?? [{ pid: 1, created_at: this.cycle, command_hash: id, summary: 'provider', elapsed_ms: 0 }], children: [...this.processes.values()] }; }
  async residualProcesses(ownership: import('../../server/adapter/paseo.ts').ProcessOwnership) { return ownership.children.flatMap(p => { const current = this.processes.get(p.pid); return current ? [current] : []; }); }
  async killProcess(identity: import('../../shared/core/controller.ts').ProcessIdentity) { const current = this.processes.get(identity.pid); if (!current) return {status:'exited' as const}; if (current.created_at !== identity.created_at || current.command_hash !== identity.command_hash) throw Error('PID 的创建时间或命令发生变化'); this.killed.push(identity.pid); this.processes.delete(identity.pid); return {status:'killed' as const}; }
  async waitAfterCancel() { this.cancelWaits.push(10000); }
  async listWorkspaces() { return [...this.workspaces].filter(([, w]) => !w.archived).map(([id, w]) => ({ id, title: w.title, cwd: w.cwd, projectRoot: w.cwd })); }
  async workspaceActivity(_workspaceId:string):Promise<{terminals:{id:string}[];scripts:{name:string;running:boolean}[];paseoOwnedWorktree?:boolean}> { return {terminals:[],scripts:[],paseoOwnedWorktree:false}; }
  cycle = 'fake-boot-1';
  observed = new Set<string>();
  sendConfirmed = new Set<string>();
  canSend(id: string) { const a = this.agents.get(id); return !!a && (this.observed.has(id) || this.sendConfirmed.has(id)) && a.status === 'idle' && !a.archivedAt && !a.pending.length; }
  workspaces = new Map<string, { cwd: string; title: string; archived: boolean }>();
  createInputs: CreateInput[] = [];
  createErrors = new Map<string, string>();
  observers = new Set<AgentObserver>();
  async emitSnapshot() { for (const observer of this.observers) await observer.snapshot(await this.listAgents()); }
  async emitUpdate(id: string) { for (const observer of this.observers) await observer.update((await this.listAgents()).get(id) ?? null, id); }
  async emitActivity(id: string, action: string, at = new Date().toISOString(), compaction = false) { for (const observer of this.observers) await observer.activity?.(id, action, at, compaction); }
  async emitError(reason: string) { for (const observer of this.observers) observer.error(reason); }
  private activeTurns = new Map<string, string>();
  watched: string[] = [];
  async observeAgents(observer: AgentObserver) { this.observers.add(observer); await observer.snapshot(await this.listAgents()); return async () => { this.observers.delete(observer); }; }
  async watchRunning(ids: string[]) { this.watched = ids.filter(id => this.isLive(id) && this.agents.get(id)?.status === 'running'); }
  daemonEpoch() { return this.cycle; }
  isLive(id: string) { return this.observed.has(id) && this.agents.get(id)?.status !== 'closed'; }
  async contextUsage(id: string) { return this.isLive(id) ? this.agents.get(id)?.lastUsage?.contextWindowUsedTokens ?? null : null; }
  /**
   * 0.13.2 C04: workspace.create.request with the real host's CreationService semantics
   * (host-source/server/server/creation/index.js): the key defaults to the per-call requestId, so
   * without a key every call creates a new workspace; one record per (kind, key), persisted
   * forever; the same key with a different request is workspace_request_key_conflict; a completed
   * key returns the same workspace after checking it still exists and its directory too; a key
   * whose provision was in flight when the host stopped stays workspace_request_outcome_unknown.
   */
  private workspaceCreations = new Map<string, { fingerprint: string; id: string | null; unknown: boolean }>();
  /** The next N keyed creations succeed on the host, then the reply is lost (client timeout). */
  workspaceReceiptsLost = 0;
  /** The next N keyed creations provision the workspace, then the host stops before recording it. */
  workspaceCrashes = 0;
  workspaceKeys() { return [...this.workspaceCreations.keys()]; }
  async createWorkspace(cwd: string, title: string, idempotencyKey?: string) {
    const key = idempotencyKey ?? `request-${++counter}`, fingerprint = JSON.stringify({ source: { kind: 'directory', path: cwd }, title });
    const record = this.workspaceCreations.get(key);
    if (record && record.fingerprint !== fingerprint) throw Error('workspace_request_key_conflict');
    if (record?.unknown) throw Error('workspace_request_outcome_unknown');
    if (record?.id) {
      const existing = this.workspaces.get(record.id);
      if (!existing) throw Error('Previously created workspace no longer exists');
      if (!fs.existsSync(existing.cwd)) throw Error(`Directory not found: ${existing.cwd}`);
      return record.id;
    }
    const id = `workspace-${++counter}`; this.workspaces.set(id, { cwd, title, archived: false }); if (![...this.projects.values()].includes(cwd)) this.projects.set(`project-${++counter}`, cwd);
    if (idempotencyKey && this.workspaceCrashes > 0) { this.workspaceCrashes--; this.workspaceCreations.set(key, { fingerprint, id: null, unknown: true }); throw Error('connection lost during workspace.create'); }
    this.workspaceCreations.set(key, { fingerprint, id, unknown: false });
    if (idempotencyKey && this.workspaceReceiptsLost > 0) { this.workspaceReceiptsLost--; throw Error('timeout waiting for workspace.create.response'); }
    return id;
  }
  projects = new Map<string, string>();
  async listProjects() { return [...this.projects].map(([id, root]) => ({ id, root })); }
  async removeProject(id: string) { const root = this.projects.get(id); if (root === undefined) throw Error('Project not found'); for (const w of this.workspaces.values()) if (w.cwd === root && !w.archived) w.archived = true; this.projects.delete(id); this.log.push(`remove project ${id}`); }
  async workspaceDirectory(id: string) { return this.workspaces.get(id)?.cwd ?? null; }
  async setFast(id:string,fast:boolean){this.agents.get(id)!.fast=fast;}
  async agentMetadata(id: string) { const a = this.agents.get(id); return a ? { ...(await this.listAgents()).get(id)!, model: a.model, thinking: a.thinking, mode: a.mode,fast:a.fast } : null; }
  async archiveWorkspace(id: string) { const w = this.workspaces.get(id); if (!w) throw Error('Workspace not found'); w.archived = true; this.log.push(`archive workspace ${id}`); }
  agents = new Map<string, FakeAgent>();
  keys = new Map<string, string>();
  receipts = new Map<string, string>();
  responder: Responder = () => ({ reply: 'ok' });
  isConnected = true;
  log: string[] = [];
  readCalls: string[] = [];
  injected = new Map<string, string>();
  reopenFails = new Set<string>();
  /** 0.8: applyConfig calls, in order; a message in applyConfigErrors makes the call throw it. */
  applyCalls: { agentId: string; config: SessionConfig }[] = [];
  applyConfigErrors = new Map<string, string>();
  applyNotice: { type: string; message: string } | null = null;
  /** Paseo announces agent.turn_started before the send call returns; tests wire this to onTurnStarted. */
  onTurnStart: ((agentId: string, turnId: string) => void) | null = null;
  /** 0.9 (R238): agent.turn_ended with the turn id; tests wire this to onTurnEnded. */
  onTurnEnd: ((agentId: string, turnId: string) => void) | null = null;
  private waiters = new Map<string, (() => void)[]>();

  /** 0.8: per-provider model-list payloads; a test rewrites an entry to { error } to simulate a failed fetch. */
  modelLists: Record<string, RawModelList> = {
    claude: { provider: 'claude', fetchedAt: '2026-09-19T00:00:00Z', models: [
      { id: 'fable-5.1', label: 'Fable 5.1', isDefault: true, thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'ultra', label: 'Ultra' }], defaultThinkingOptionId: 'high' },
      { id: 'haiku-5', label: 'Haiku 5', description: '最快的模型', thinkingOptions: [] },
    ] },
    codex: { provider: 'codex', fetchedAt: '2026-09-19T00:00:00Z', models: [
      { id: 'gpt-6-astra', label: 'GPT-6 Astra', isDefault: true, thinkingOptions: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }], defaultThinkingOptionId: 'medium' },
      { id: 'gpt-5.5', label: 'GPT-5.5', thinkingOptions: [] },
    ] },
  };

  connected() { return this.isConnected; }

  async listModels(provider: string): Promise<RawModelList> {
    return this.modelLists[provider] ?? { provider, models: null, error: `unknown provider ${provider}` };
  }

  /** S7b: a closed or archived session cannot be configured — the engine must send first. */
  async applyConfig(agentId: string, config: SessionConfig): Promise<{ type: string; message: string } | null> {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error('Agent not found');
    if (agent.archivedAt || agent.status === 'closed') throw new Error('Agent is archived');
    const error = this.applyConfigErrors.get(agentId) ?? this.applyConfigErrors.get('*');
    if (error) throw new Error(error);
    this.applyCalls.push({ agentId, config: { ...config } });
    agent.model = config.model; agent.thinking = config.thinking; agent.mode = config.mode;
    return this.applyNotice;
  }

  async listAgents() {
    return new Map([...this.agents.values()].map(a => [a.id, { id: a.id, status: a.status, rawStatus: a.status, live: this.isLive(a.id), provider: a.provider, title: a.title, archivedAt: a.archivedAt, pendingPermissions: a.pending, cwd: a.cwd, workspaceId: a.workspaceId, labels: a.labels }]));
  }

  /** F2-I9: hold session creation so a test can stop or abandon a round mid-dispatch. */
  createGate: Promise<void> | null = null;
  createEntered = 0;
  async createAgent(input: CreateInput) {
    this.createEntered++;
    if (this.createGate) await this.createGate;
    const error = this.createErrors.get(input.idempotencyKey); if (error) throw new SendError(error, error.includes('outcome_unknown') ? 'outcome_unknown' : 'other');
    const existing = this.keys.get(input.idempotencyKey);
    if (existing) return existing;
    const id = `agent-${++counter}`;
    this.createInputs.push({ ...input });
    this.agents.set(id, { id, provider: input.provider, mode: input.mode, thinking: input.thinking, model: input.model, title: input.title, cwd: input.cwd, env: input.env, status: 'idle', archivedAt: null, timeline: [], pending: [], lastUsage: null, turnError: null, sends: [], systemPrompt: input.systemPrompt ?? null, workspaceId: input.workspaceId, labels: { ...input.labels, ...(input.parent ? { 'paseo.parent-agent-id': input.parent } : {}) }, fast: input.fast, terminal: input.provider !== 'devin' });
    this.keys.set(input.idempotencyKey, id);
    this.log.push(`create ${id} ${input.provider}/${input.mode}`);
    return id;
  }

  async send(agentId: string, text: string, messageId: string) {
    const injected = this.injected.get(messageId) ?? this.injected.get('*');
    if (injected) throw new SendError(injected, injected.includes('outcome_unknown') ? 'outcome_unknown' : 'key_conflict');
    const agent = this.agents.get(agentId);
    if (!agent) throw new SendError('Agent not found', 'not_found');
    // F6: a Kimi Plan session cannot be reopened after a restart.
    if (agent.status === 'closed' && agent.provider === 'kimi' && agent.mode === 'plan') throw new SendError('Unknown error (Already in plan mode)', 'other');
    // Tests: an unexpected reopen failure of a session whose capability says it resumes natively.
    if (agent.status === 'closed' && this.reopenFails.has(agent.provider)) throw new SendError('Unknown error (resume failed)', 'other');
    const key = `${agentId}:${messageId}`;
    if (this.receipts.has(key)) {
      if (this.receipts.get(key) !== text) throw new SendError('agent_request_key_conflict', 'key_conflict');
      return; // deduplicated
    }
    this.receipts.set(key, text);
    agent.pending = []; // G9: a new message cancels the pending requests.
    agent.sends.push(messageId);
    this.log.push(`send ${agentId} ${messageId}`);
    // S9: sending to an archived session retrieves it as it was — archivedAt clears.
    agent.archivedAt = null;
    this.runTurn(agent, text, messageId, this.responder(agent, text, messageId));
  }

  /** One turn: the user message, the Turn's items (all carrying the turn id), the hooks at both ends. */
  private runTurn(agent: FakeAgent, text: string, messageId: string, turn: Turn): string {
    this.observed.add(agent.id);
    const agentId = agent.id;
    const turnId = `turn-${++counter}`;
    this.activeTurns.set(agentId, turnId);
    agent.timeline.push({ type: 'user_message', text, messageId, turnId });
    agent.status = 'running';
    agent.turnError = null;
    this.onTurnStart?.(agentId, turnId);
    // What the agent says before a long command, e.g. Codex announcing its plan before Start-Sleep.
    if (turn.partial) agent.timeline.push({ type: 'assistant_message', text: turn.partial, turnId });
    const finish = () => {
      if (agent.status !== 'running' || this.activeTurns.get(agentId) !== turnId) return;
      if (turn.error) { agent.turnError = turn.error; agent.status = 'error'; }
      else {
        if (turn.compaction) {
          agent.timeline.push({ type: 'compaction', status: 'loading', turnId });
          agent.timeline.push({ type: 'compaction', status: 'completed', trigger: turn.compaction.trigger, ...(turn.compaction.preTokens !== undefined ? { preTokens: turn.compaction.preTokens } : {}), turnId });
        }
        if (turn.writeFile) { try { fs.writeFileSync(path.join(agent.cwd, turn.writeFile), 'x'); } catch { /* project removed after the test */ } }
        agent.timeline.push({ type: 'tool_call', callId: `c-${messageId}`, detail: { type: 'read', filePath: 'README.md' }, turnId });
        agent.timeline.push({ type: 'assistant_message', text: turn.reply ?? '', turnId });
        agent.lastUsage = turn.usage === null ? null : typeof turn.usage === 'object' ? turn.usage : { inputTokens: turn.usage ?? 100, outputTokens: 20 };
        agent.status = 'idle';
      }
      this.wake(agentId);
      this.onTurnEnd?.(agentId, turnId);
    };
    // A gated turn only finishes once the test releases the promise — replaces racy delayMs windows.
    const schedule = () => { const run = () => setTimeout(finish, turn.delayMs ?? 5).unref(); if (turn.gate) void turn.gate.then(run); else run(); };
    if (turn.permission) {
      const id = `perm-${messageId}`;
      agent.pending.push({ id, name: turn.permission.name, kind: 'tool', title: turn.permission.title ?? null });
      this.wake(agentId);
      (agent as FakeAgent & { afterPermission?: () => void }).afterPermission = schedule;
    } else {
      schedule();
    }
    return turnId;
  }

  /**
   * 0.9 (R238): the host types in the participant's native page — a turn the room did not start.
   * Returns its turn id. `turn` is what the agent does (reply, usage, a compaction...).
   */
  nativeSend(agentId: string, text: string, turn: Turn = { reply: 'ok' }): string {
    const agent = this.agents.get(agentId)!;
    agent.archivedAt = null;
    return this.runTurn(agent, text, `native-${++counter}`, turn);
  }

  /** 0.9 (R238): a turn read back by its id, the way the real adapter reads it. */
  async readTurn(agentId: string, turnId: string): Promise<TurnRead> {
    const agent = this.agents.get(agentId)!;
    if (!this.isLive(agentId)) throw new Error('test: readTurn on an unobserved session would reopen it');
    this.turnReads.push(`${agentId}:${turnId}`);
    const items = agent.timeline.map((item, i) => ({ item, seq: i + 1 })).filter(x => x.item.turnId === turnId);
    return {
      found: items.length > 0,
      hostTexts: items.filter(x => x.item.type === 'user_message').map(x => x.item.text ?? ''),
      text: items.filter(x => x.item.type === 'assistant_message').map(x => x.item.text).join('\n\n'),
      toolCount: items.filter(x => x.item.type === 'tool_call').length, files: [],
      compactions: items.filter(x => x.item.type === 'compaction' && x.item.status === 'completed').map(x => ({ seq: x.seq, turnId, trigger: (x.item.trigger ?? null) as 'auto' | 'manual' | null, preTokens: x.item.preTokens ?? null })),
      usage: agent.lastUsage,
    };
  }
  turnReads: string[] = [];

  resolvePermission(agentId: string) {
    const agent = this.agents.get(agentId)!;
    agent.pending = [];
    (agent as FakeAgent & { afterPermission?: () => void }).afterPermission?.();
    this.wake(agentId);
  }

  private wake(agentId: string) {
    for (const w of this.waiters.get(agentId) ?? []) w();
    this.waiters.set(agentId, []);
  }

  async waitForFinish(agentId: string, timeoutMs: number): Promise<WaitResult> {
    const agent = this.agents.get(agentId);
    if (!agent) return { status: 'error', error: 'Agent not found', lastMessage: null, permissions: [], usage: null, agentStatus: null };
    const snapshot = (status: WaitResult['status']): WaitResult => ({ status, error: agent.turnError, lastMessage: null, permissions: agent.pending, usage: agent.lastUsage, agentStatus: agent.status });
    if (agent.status === 'closed') return snapshot('idle');
    if (agent.pending.length) return snapshot('permission');
    if (agent.status !== 'running') return snapshot(agent.status === 'error' ? 'error' : 'idle');
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref();
      const list = this.waiters.get(agentId) ?? [];
      list.push(() => { clearTimeout(timer); resolve(); });
      this.waiters.set(agentId, list);
    });
    if (agent.pending.length) return snapshot('permission');
    if (agent.status === 'running') return snapshot('timeout');
    return snapshot(agent.status === 'error' ? 'error' : 'idle');
  }

  /** 0.9 (§9.1): the compaction scan cannot reach its start (the page limit in the real adapter). */
  scanIncomplete = false;
  readSince: (string | null)[] = [];

  async readReply(agentId: string, messageId: string, since?: string | null): Promise<ReplyRead> {
    if (!this.isLive(agentId)) throw new Error('test: readReply on an unobserved session would reopen it');
    this.readCalls.push(`${agentId}:${messageId}`);
    this.readSince.push(since ?? null);
    const agent = this.agents.get(agentId)!;
    if (agent.status === 'closed') throw new Error('test: readReply on a closed session would reopen it');
    const start = agent.timeline.findIndex(i => i.type === 'user_message' && i.messageId === messageId);
    if (start < 0) return { found: false, text: '', toolCount: 0, files: [], turnId: null, userMessageFound: false };
    const rest = agent.timeline.slice(start + 1);
    const end = rest.findIndex(i => i.type === 'user_message');
    const items = end < 0 ? rest : rest.slice(0, end);
    const from = since ? agent.timeline.findIndex(i => i.type === 'user_message' && i.messageId === since) : 0;
    const compactions = this.scanIncomplete ? [] : agent.timeline.map((item, i) => ({ item, seq: i + 1 })).slice(Math.max(0, from))
      .filter(x => x.item.type === 'compaction' && x.item.status === 'completed')
      .map(x => ({ seq: x.seq, turnId: x.item.turnId ?? null, trigger: (x.item.trigger ?? null) as 'auto' | 'manual' | null, preTokens: x.item.preTokens ?? null }));
    return { found: true, finalText: items.findLast(i => i.type === 'assistant_message')?.text ?? null, text: items.filter(i => i.type === 'assistant_message').map(i => i.text).join('\n\n'), toolCount: items.filter(i => i.type === 'tool_call').length, files: [], turnId: null, userMessageFound: true, compactions, scanComplete: !this.scanIncomplete };
  }

  /**
   * 0.9 (§9.1): Codex's manual compaction as measured — an autonomous turn between two room
   * turns, only compaction items, no preTokens; usage afterwards may even rise.
   */
  autonomousCompaction(agentId: string, usedAfter?: number): string {
    const agent = this.agents.get(agentId)!;
    const turnId = `autonomous-${++counter}`;
    agent.timeline.push({ type: 'user_message', text: '/compact', turnId: null });
    // Paseo announces the CLI's own turn like any other (agent-manager.js:115-117).
    this.onTurnStart?.(agentId, turnId);
    agent.timeline.push({ type: 'compaction', status: 'loading', trigger: 'manual', turnId });
    agent.timeline.push({ type: 'compaction', status: 'completed', trigger: 'manual', turnId });
    if (usedAfter !== undefined) agent.lastUsage = { ...(agent.lastUsage ?? {}), contextWindowUsedTokens: usedAfter };
    this.onTurnEnd?.(agentId, turnId);
    return turnId;
  }

  async cancel(agentId: string) {
    this.activeTurns.delete(agentId);
    const agent = this.agents.get(agentId)!;
    if (!agent || agent.status === 'closed') throw Error('Agent not found');
    this.log.push(`cancel ${agentId}`);
    if (agent.status === 'running') { agent.status = 'idle'; agent.pending = []; this.wake(agentId); }
  }

  async archive(agentId: string) {
    this.activeTurns.delete(agentId); this.observed.delete(agentId);
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error('Agent not found');
    agent.archivedAt = new Date().toISOString();
    agent.status = 'closed';
    this.log.push(`archive ${agentId}`);
  }

  /** Daemon restart: every session closes; running turns are lost. */
  restart() {
    this.activeTurns.clear();
    this.cycle = `fake-boot-${++counter}`; this.observed.clear(); this.sendConfirmed.clear();
    for (const a of this.agents.values()) { a.status = 'closed'; a.pending = []; }
  }

  userMessages(agentId: string, messageId?: string) {
    return this.agents.get(agentId)!.timeline.filter(i => i.type === 'user_message' && (!messageId || i.messageId === messageId)).length;
  }
}

export function tempHome(): { home: string; project: string; cleanup: () => void } {
  fs.mkdirSync(UNIT_ROOT, { recursive: true });
  const home = fs.mkdtempSync(path.join(UNIT_ROOT, 'home-'));
  const project = fs.mkdtempSync(path.join(UNIT_ROOT, 'project-'));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ daemon: { listen: '127.0.0.1:1' }, plugins: {} }));
  process.env.PASEO_HOME = home;
  return { home, project, cleanup: () => cleanupTestPaths(home, project) };
}

export async function until(check: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
