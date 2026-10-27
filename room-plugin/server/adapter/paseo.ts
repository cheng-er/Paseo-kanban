// The only module that talks to the daemon. Everything the engine needs from Paseo
// goes through RoomAdapter, so tests can inject replies and errors.
//
// Waking rule (spike S2): agents.list, agents.ref().refresh() and a subscribe that is
// released at once leave a closed session closed; timeline.refetch reopens it. The
// adapter therefore only reads a timeline in readReply, and the engine only calls
// readReply for a turn that has just finished on an open session.
import type { WorkerConnection } from './connection.ts';
import { providerTransport, type TransportEvidence } from '../../shared/core/transport.ts';
import { paseoHome } from './connection.ts';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProcessIdentity } from '../../shared/core/controller.ts';
import { captureProcesses, residualProcesses, killOwnedProcess } from './processes.ts';
import type { RawModelList } from '../../shared/core/models.ts';
import type { SessionConfig } from '../../shared/core/record.ts';
import {providerWaitSignal,type ProviderWait} from '../../shared/core/provider-wait.ts';
import type { PaseoAgent as AgentSnapshotPayload } from '@getpaseo/client';

export interface AgentBrief {
  fast?:boolean;
  activeTurnStartedAt?:string|null;
  activeTurnId?:string|null;
  pendingWork?:number;
  id: string;
  status: 'initializing' | 'idle' | 'running' | 'error' | 'closed';
  provider: string;
  title: string | null;
  archivedAt: string | null;
  pendingPermissions: { id: string; name: string; kind: string; title: string | null }[];
  live?: boolean;
  cwd?: string;
  workspaceId?: string | null;
  labels?: Record<string, string>;
  updatedAt?: string;
  lastUserMessageAt?: string | null;
  attentionReason?: string | null;
  rawStatus?: AgentBrief['status'];
}

/** 0.9 (R239): `systemPrompt` — creation-only; Paseo maps it per provider (S12). */
export interface CreateInput { provider: string; model: string | null; thinking: string | null; mode: string | null; cwd: string; title: string; env: Record<string, string>; idempotencyKey: string; systemPrompt?: string | null; workspaceId?: string; parent?: string; labels?: Record<string, string>; fast?: boolean; terminal?: boolean }
export interface WaitResult { status: 'idle' | 'error' | 'permission' | 'timeout'; error: string | null; lastMessage: string | null; permissions: AgentBrief['pendingPermissions']; usage: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null; agentStatus: string | null }
export interface ReplyRead {
  found: boolean; text: string; toolCount: number; files: string[]; turnId: string | null; userMessageFound: boolean;
  /** Last assistant message after the last tool call; null when no final answer was observed. */
  finalText?: string | null;
  /**
   * 0.9 (§9.1): completed `compaction` items from the previous room message (`since`) to the end of
   * the timeline — this turn, and anything between the two room turns (Codex's manual compaction
   * runs in an autonomous turn there). `scanComplete` is false when that range could not be read
   * whole (the start was not reached within the page limit).
   */
  compactions?: CompactionItem[];
  scanComplete?: boolean;
}
export interface CompactionItem { seq: number; turnId: string | null; trigger: 'auto' | 'manual' | null; preTokens: number | null }

/**
 * 0.9 (R238): one turn read back by its turn id — only right after it ended on an open session.
 * `hostTexts` are its user messages in order; the reply is read the way room replies are
 * (extractReply); `usage` comes from the session snapshot, not the timeline.
 */
export interface TurnRead {
  found: boolean;
  hostTexts: string[];
  text: string; toolCount: number; files: string[];
  compactions: CompactionItem[];
  usage: { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null;
}

/** Timeline entry types produced by the provider itself; host messages and plugin-inserted cards do not count as controller activity (A4). */
export const CONTROLLER_ACTIVITY_TYPES = new Set(['tool_call', 'assistant_message', 'reasoning', 'compaction']);
export type SendErrorCode = 'outcome_unknown' | 'key_conflict' | 'not_found' | 'other';
export class SendError extends Error {
  readonly code: SendErrorCode;
  constructor(message: string, code: SendErrorCode) { super(message); this.code = code; }
}

export function classifySendError(message: string): SendErrorCode {
  if (message.includes('agent_request_outcome_unknown')) return 'outcome_unknown';
  if (message.includes('agent_request_key_conflict')) return 'key_conflict';
  if (/not found|Unknown agent|does not exist/i.test(message)) return 'not_found';
  return 'other';
}

export interface RoomAdapter {
  connected(): boolean;
  listAgents(options?:{fresh?:boolean}): Promise<Map<string, AgentBrief>>;
  /** R201: the provider's model list, fetched fresh on every call — no caching anywhere. */
  listModels(provider: string): Promise<RawModelList>;
  /**
   * R203/§8: align a live session to model/thinking/mode — applyAgentConfig when the daemon
   * advertises it, else the setters in model → thinking → mode order. Returns Paseo's notice.
   */
  applyConfig(agentId: string, config: SessionConfig): Promise<{ type: string; message: string } | null>;
  createAgent(input: CreateInput): Promise<string>;
  send(agentId: string, text: string, messageId: string): Promise<void>;
  waitForFinish(agentId: string, timeoutMs: number): Promise<WaitResult>;
  /** `since`: the previous room message in this session — the compaction scan starts there (§9.1). */
  readReply(agentId: string, messageId: string, since?: string | null): Promise<ReplyRead>;
  /** 0.9 (R238): a turn the room did not start, by turn id; the caller checks the session is open first. */
  readTurn(agentId: string, turnId: string): Promise<TurnRead>;
  cancel(agentId: string): Promise<void>;
  archive(agentId: string): Promise<void>;
}

/** Controller operations still cross the daemon boundary only here. */
export interface ControllerAdapter extends RoomAdapter {
  setFast?(agentId:string,fast:boolean):Promise<void>;
  transport?(provider: string): Promise<TransportEvidence>;
  assertProvider(provider: string): Promise<void>;
  providerOptions(options?:{fresh?:boolean}): Promise<{ id: string; unavailableReason?:string|null; modes: { id: string; label: string; planning: boolean }[] }[]>;
  daemonEpoch(): string | null;
  isLive(agentId: string): boolean;
  /** Delivery evidence only; subscription snapshots never grant timeline access. */
  canSend(agentId: string): boolean;
  /** 0.13.2 C04: with idempotencyKey the host returns the same workspace for a retried request (see adapter). */
  createWorkspace(cwd: string, title: string, idempotencyKey?: string): Promise<string>;
  archiveWorkspace(workspaceId: string): Promise<void>;
  contextUsage(agentId: string): Promise<number | null>;
  workspaceDirectory(workspaceId: string): Promise<string | null>;
  /** Metadata only: fetchAgent does not load a provider or read its timeline. */
  agentMetadata(agentId: string): Promise<(AgentBrief & SessionConfig) | null>;
  observeAgents(observer: AgentObserver): Promise<() => Promise<void>>;
  watchRunning(agentIds: string[]): Promise<void>;
  listWorkspaces(): Promise<{ id: string; title: string; cwd: string; projectRoot: string }[]>;
  workspaceActivity(workspaceId:string): Promise<{terminals:{id:string}[];scripts:{name:string;running:boolean}[];paseoOwnedWorktree?:boolean}>;
  /** 0.13.1: sidebar project entries (archived ones excluded by the host). */
  listProjects(): Promise<{ id: string; root: string }[]>;
  /** 0.13.1: removes the sidebar entry; the host archives any still-active workspace in it, so callers must check first. Files stay on disk. */
  removeProject(projectId: string): Promise<void>;
  captureProcesses(agentId: string, cwd: string, previous: ProcessOwnership | null): Promise<ProcessOwnership>;
  residualProcesses(ownership: ProcessOwnership): Promise<ProcessIdentity[]>;
  killProcess(identity: ProcessIdentity): Promise<{status: 'killed' | 'exited'}>;
  waitAfterCancel(): Promise<void>;
}
export interface ProcessOwnership { roots: ProcessIdentity[]; children: ProcessIdentity[] }
export interface AgentObserver {
  snapshot(agents: Map<string, AgentBrief>): void | Promise<void>;
  reconciled?(): void | Promise<void>;
  update(agent: AgentBrief | null, id: string): void | Promise<void>;
  error(reason: string): void;
  waiting?(id:string,wait:ProviderWait|null,at:string):void|Promise<void>;
  activity?(id: string, action: string, at: string, compaction: boolean): void | Promise<void>;
  /** 0.15: a running session opened a native sub-agent (Claude/Codex mark these detail.type='sub_agent'). */
  subagent?(id: string, call: { callId: string; title: string }, at: string): void | Promise<void>;
  /** 0.15: a running session used its own to-do tool (Claude TaskCreate / TodoWrite, Codex update_plan). */
  todo?(id: string, call: { callId: string; name: string }, at: string): void | Promise<void>;
}
const TODO_TOOLS = new Set(['TaskCreate', 'TodoWrite', 'update_plan']);
/** 0.15: the session's built-in to-do tool, which the 任务台 cannot see; null for anything else. */
export function todoToolCall(item: unknown): { callId: string; name: string } | null {
  if (!item || typeof item !== 'object') return null;
  const entry = item as { type?: unknown; callId?: unknown; name?: unknown };
  return entry.type === 'tool_call' && typeof entry.name === 'string' && TODO_TOOLS.has(entry.name) && typeof entry.callId === 'string' && entry.callId ? { callId: entry.callId, name: entry.name } : null;
}
/** 0.15: a native sub-agent call in a timeline entry, or null. ACP providers (Devin) do not mark them. */
export function subagentCall(item: unknown): { callId: string; title: string } | null {
  if (!item || typeof item !== 'object') return null;
  const entry = item as { type?: unknown; callId?: unknown; name?: unknown; detail?: unknown };
  const detail = (entry.detail && typeof entry.detail === 'object' ? entry.detail : {}) as { type?: unknown; description?: unknown; subAgentType?: unknown };
  if (entry.type !== 'tool_call' || detail.type !== 'sub_agent' || typeof entry.callId !== 'string' || !entry.callId) return null;
  const pick = [detail.description, detail.subAgentType, entry.name].find(v => typeof v === 'string' && v.trim()) as string | undefined;
  return { callId: entry.callId, title: Array.from((pick ?? '子智能体').trim()).slice(0, 80).join('') };
}

function describe(error: unknown): string { return error instanceof Error ? error.message : String(error); }

const PATH_KEYS = ['filePath', 'file_path', 'path'];

export class PaseoAdapter implements ControllerAdapter {
  private readonly connection: WorkerConnection;
  private readonly epochReader: () => string | null;
  private readonly log: (line:string) => void;
  private cycle: string | null = null;
  private observed = new Set<string>();
  private sendConfirmed = new Set<string>();
  private snapshots = new Map<string, AgentSnapshotPayload>();
  private snapshotReady=false;
  private listFlight:Promise<Map<string,AgentBrief>>|null=null;
  private listAt=-Infinity;
  private listCache:Map<string,AgentBrief>|null=null;
  private providerCache:{at:number;promise:ReturnType<PaseoAdapter['fetchProviderOptions']>}|null=null;
  /** O03: the last timeline subscription sent on this connection; null after a reconnect. */
  private watchedRunningKey: string | null = null;
  /** R08: bumped by every connection/daemon-epoch change so an in-flight subscribe cannot mark a newer link. */
  private connectionVersion = 0;
  constructor(connection: WorkerConnection, options?: { epoch?: () => string | null; log?:(line:string)=>void }) {
    this.connection = connection;
    this.log=options?.log??(line=>console.warn(line));
    this.epochReader = options?.epoch ?? (() => {
      const file = path.join(paseoHome(), 'paseo.pid');
      try {
        const identity = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Number.isSafeInteger(identity.pid) || identity.pid <= 0 || typeof identity.startedAt !== 'string' || !Number.isFinite(Date.parse(identity.startedAt))) return null;
        // Paseo rewrites this file for heartbeat; mtime is not a boot identity.
        return `${identity.pid}:${identity.startedAt}:${identity.serverId ?? ''}`;
      }
      catch { return null; } // No boot identity means no permission to read a timeline.
    });
  }

  daemonEpoch(): string | null {
    const next = this.epochReader();
    if (next !== this.cycle) { this.observed.clear(); this.sendConfirmed.clear(); this.snapshotReady=false;this.listCache=null;this.watchedRunningKey = null; this.connectionVersion++; this.cycle = next; }
    return next;
  }

  /** Only called for a turn event actually received by this plugin instance. */
  observeTurn(agentId: string): void { if (this.daemonEpoch()) this.observed.add(agentId); }
  observeClosed(agentId: string): void { this.observed.delete(agentId); this.sendConfirmed.delete(agentId); }
  isLive(agentId: string): boolean { return Boolean(this.daemonEpoch() && this.observed.has(agentId)); }
  canSend(agentId: string): boolean {
    if (!this.daemonEpoch() || !this.connected() || !(this.sendConfirmed.has(agentId) || this.observed.has(agentId))) return false;
    const agent = this.snapshots.get(agentId);
    return !!agent && !agent.archivedAt && agent.status === 'idle' && !(agent.pendingPermissions ?? []).length;
  }
  private requireLive(agentId: string): void {
    if (!this.isLive(agentId)) throw new Error('会话已关闭或本次守护进程启动周期未观察到回合，拒绝读取时间线');
  }

  connected(): boolean { return this.connection.status === 'connected'; }
  async captureProcesses(id: string, cwd: string, previous: ProcessOwnership | null): Promise<ProcessOwnership> { return captureProcesses(paseoHome(), id, cwd, previous); }
  async residualProcesses(ownership: ProcessOwnership): Promise<ProcessIdentity[]> { return residualProcesses(ownership); }
  async killProcess(identity: ProcessIdentity): Promise<{status:'killed'|'exited'}> { return killOwnedProcess(identity); }
  async waitAfterCancel(): Promise<void> { await new Promise(resolve => setTimeout(resolve, 10000)); }
  async listWorkspaces() {
    const all: { id: string; title: string; cwd: string; projectRoot: string }[] = [], seen = new Set<string>(); let cursor: string | undefined;
    for (;;) {
      const page = await this.connection.api.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const w of page.entries) if (w.workspaceDirectory) all.push({ id: w.id, title: w.title || w.name, cwd: w.workspaceDirectory, projectRoot: w.projectRootPath });
      if (!page.pageInfo.hasMore) break;
      if (!page.pageInfo.nextCursor || seen.has(page.pageInfo.nextCursor)) throw Error('工作区分页游标无效');
      cursor = page.pageInfo.nextCursor; seen.add(cursor);
    }
    return all;
  }
  async workspaceActivity(workspaceId:string) {
    const [terminals,workspace]=await Promise.all([this.connection.api.terminals.list({workspaceId}),this.connection.api.workspaces.ref(workspaceId).refresh()]);
    if(!workspace)throw Error('工作区不存在');
    // 0.15.6: the SDK terminal list contains open sessions; scripts expose their running/stopped lifecycle.
    // 0.16.0 fix: only the host-owned backing can be deleted by workspace archive.
    const runtimeOwned=workspace.gitRuntime?.isPaseoOwnedWorktree;
    if(typeof runtimeOwned!=='boolean'&&!['worktree','directory','checkout','local_checkout'].includes(workspace.workspaceKind))throw Error('工作区归属描述不可用');
    const paseoOwnedWorktree=runtimeOwned??(workspace.workspaceKind==='worktree');
    return {paseoOwnedWorktree,terminals:terminals.entries.filter(t=>t.workspaceId===workspaceId).map(t=>({id:t.id})),scripts:workspace.scripts.map(s=>({name:s.scriptName,running:s.lifecycle==='running'}))};
  }
  private brief(a: AgentSnapshotPayload): AgentBrief {
    if (a.status === 'closed' || a.archivedAt) this.observeClosed(a.id);
    const live = this.isLive(a.id);
    return { id: a.id, status: live ? a.status as AgentBrief['status'] : 'closed', rawStatus: a.status as AgentBrief['status'], live, provider: a.provider, title: a.title ?? null, archivedAt: a.archivedAt ?? null,
      cwd: a.cwd, workspaceId: a.workspaceId, labels: a.labels, updatedAt: String(a.updatedAt), lastUserMessageAt: a.lastUserMessageAt ?? null,
      activeTurnStartedAt:a.activeTurn?.startedAt??null,activeTurnId:a.activeTurn?.turnId??null,pendingWork:a.activeTurn?1:0,attentionReason: a.attentionReason ?? null, pendingPermissions: (a.pendingPermissions ?? []).map(p => ({ id: p.id, name: p.name, kind: p.kind, title: p.title ?? null })) };
  }
  /** SDK 0.8 has no owned-subscription handle. This worker owns its socket;
   * subscribe:{} activates the legacy slot, reconnect replaces it, close releases it.
   * Snapshots confirm delivery eligibility, never permission to read a timeline. */
  async observeAgents(observer: AgentObserver): Promise<() => Promise<void>> {
    type ScanMode='recovery'|'periodic';
    let stopped = false, scanning = false, pending:ScanMode|null = null,lastWarning=-Infinity;
    const changes = new Map<string, AgentSnapshotPayload | null>();
    const report = (error: unknown) => observer.error(describe(error));
    const reconcile = async (mode:ScanMode='recovery') => {
      if (stopped||mode==='periodic'&&!this.connected()) return;
      // 0.19 perf: a reconnect queued during a periodic scan still requires recovery, not another tick.
      if (scanning) { pending=pending==='recovery'||mode==='recovery'?'recovery':'periodic'; return; }
      this.daemonEpoch();const version=this.connectionVersion;
      scanning = true; changes.clear();
      try {
        const all = new Map<string, AgentSnapshotPayload>(), seen = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
          const page = await this.connection.api.agents.list({ filter: { includeArchived: true }, ...(!cursor ? { subscribe: {} } : {}), page: { limit: 200, ...(cursor ? { cursor } : {}) } });
          for (const entry of page.entries) all.set(entry.agent.id, entry.agent);
          if (!page.pageInfo.hasMore) break;
          if (!page.pageInfo.nextCursor || seen.has(page.pageInfo.nextCursor)) throw Error('会话列表分页游标无效，恢复未完成');
          cursor = page.pageInfo.nextCursor; seen.add(cursor);
        }
        for (const [id, agent] of changes) { if (agent) all.set(id, agent); else all.delete(id); }
        if (!stopped&&version===this.connectionVersion) {
          this.snapshots = all;this.snapshotReady=true; this.sendConfirmed = new Set([...all].filter(([,a])=>!a.archivedAt&&a.status!=='closed').map(([id])=>id));
          if(mode==='recovery')await observer.snapshot(new Map([...all].map(([id, a]) => [id, this.brief(a)])));
          else await observer.reconciled?.();
        }
      } catch (error) {
        if (!stopped&&version===this.connectionVersion) {
          if(mode==='recovery')report(error);
          // 0.19 perf: a failed safety scan keeps observation valid; log at most once per minute.
          else if(Date.now()-lastWarning>=60000){lastWarning=Date.now();this.log(`agent snapshot reconciliation failed: ${describe(error)}`);}
        }
      }
      finally { scanning = false; if (pending && !stopped) { const next=pending;pending=null; await reconcile(next); } }
    };
    // Listen before the snapshot request so buffered daemon updates cannot fall into a gap.
    const off = this.connection.raw.on(event => {
      if (stopped) return;
      if (event.type === 'agent_update') {
        const id = event.payload.kind === 'upsert' ? event.payload.agent.id : event.payload.agentId;
        const a = event.payload.kind === 'upsert' ? event.payload.agent : null;
        if (scanning) changes.set(id, a);
        if (a) { this.daemonEpoch(); this.snapshots.set(id, a); if (!a.archivedAt && a.status !== 'closed') this.sendConfirmed.add(id); else this.observeClosed(id); } else { this.snapshots.delete(id); this.observeClosed(id); }
        Promise.resolve().then(() => observer.update(a ? this.brief(a) : null, id)).catch(report);
      } else if (event.type === 'agent_stream') {
        const { agentId: id, event: item, timestamp } = event;
        if (['turn_started', 'turn_completed', 'turn_failed', 'turn_canceled'].includes(item.type)) this.observeTurn(id);
        const waiting=providerWaitSignal(item,Date.parse(timestamp));if(waiting!==undefined&&observer.waiting&&this.isLive(id)){Promise.resolve().then(()=>observer.waiting!(id,waiting,timestamp)).catch(report);return;}
        if(['turn_started','turn_completed','turn_canceled'].includes(item.type)&&observer.waiting)Promise.resolve().then(()=>observer.waiting!(id,null,timestamp)).catch(report);
        if (item.type !== 'timeline' || !this.isLive(id) || this.snapshots.get(id)?.status !== 'running') return;
        const entry = item.item;
        const call = observer.subagent ? subagentCall(entry) : null;
        if (call) Promise.resolve().then(() => observer.subagent!(id, call, timestamp)).catch(report);
        const todo = observer.todo ? todoToolCall(entry) : null;
        if (todo) Promise.resolve().then(() => observer.todo!(id, todo, timestamp)).catch(report);
        // Only provider-generated entries count as activity: host/user messages and
        // plugin-inserted timeline items must not clear the controller-silence banner.
        if (!CONTROLLER_ACTIVITY_TYPES.has(entry.type)) return;
        const action = entry.type === 'tool_call' ? `工具：${entry.title || entry.name}` : entry.type === 'assistant_message' ? '在回复' : entry.type === 'reasoning' ? '在思考' : '上下文压缩';
        Promise.resolve().then(() => observer.activity?.(id, action, timestamp, entry.type === 'compaction')).catch(report);
      }
    });
    const offStatus = this.connection.onStatus(status => {
      if (stopped) return;
      this.watchedRunningKey = null; this.connectionVersion++;
      this.snapshotReady=false;this.listCache=null;this.providerCache=null;
      if (status === 'connected') void reconcile();
      else { this.sendConfirmed.clear(); observer.error('期间未观察：插件与守护进程连接中断'); }
    });
    await reconcile();
    // 0.19 perf: heal missed agent updates with a full scan using the existing observation slot.
    const timer=setInterval(()=>{if(this.connected())void reconcile('periodic');},60000);timer.unref?.();
    return async () => {
      if (stopped) return;
      stopped = true; clearInterval(timer);off(); offStatus();this.snapshotReady=false;this.listCache=null; this.snapshots.clear(); this.sendConfirmed.clear();
      // Closing the plugin-owned worker connection releases all its legacy slots.
      // It does not cancel, archive, or stop any provider session.
      await this.connection.close();
    };
  }
  async watchRunning(agentIds: string[]): Promise<void> {
    const running=agentIds.filter(id => this.isLive(id) && this.snapshots.get(id)?.status === 'running').sort();
    const key=running.join('\n');
    // O03: the engine calls this every second; only a changed set (or a rebuilt connection) needs a new subscription.
    if(key===this.watchedRunningKey)return;
    const version=this.connectionVersion;
    await this.connection.raw.setAgentTimelineSubscription(running);
    // R08: if a reconnect happened while this call was in flight, the new link still needs its own subscription.
    if(version===this.connectionVersion)this.watchedRunningKey=key;
  }

  async listAgents(options:{fresh?:boolean}={}): Promise<Map<string, AgentBrief>> {
    this.daemonEpoch();
    // 0.19 perf: write recovery must start its own request after the write, even during a shared read.
    if(options.fresh)return this.fetchAgents();
    // 0.19 perf: existing worker observations already maintain a complete registry; writes opt out.
    if(this.snapshotReady&&this.connected())return new Map([...this.snapshots].map(([id,a])=>[id,this.brief(a)]));
    if(this.listCache&&Date.now()-this.listAt<1000)return new Map(this.listCache);
    if(!this.listFlight){
      const version=this.connectionVersion;
      const promise=this.fetchAgents().then(agents=>{if(version===this.connectionVersion){this.listCache=agents;this.listAt=Date.now();}return agents;});
      this.listFlight=promise;void promise.finally(()=>{if(this.listFlight===promise)this.listFlight=null;}).catch(()=>{});
    }
    return new Map(await this.listFlight);
  }
  private async fetchAgents(): Promise<Map<string, AgentBrief>> {
    const out = new Map<string, AgentBrief>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      const page = await this.connection.api.agents.list({ filter: { includeArchived: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const { agent } of page.entries) { this.snapshots.set(agent.id, agent); out.set(agent.id, this.brief(agent)); }
      if (!page.pageInfo.hasMore) break;
      if (!page.pageInfo.nextCursor || seen.has(page.pageInfo.nextCursor)) throw Error('会话列表分页游标无效，不能使用不完整快照');
      cursor = page.pageInfo.nextCursor;
      seen.add(cursor);
    }
    return out;
  }

  async listModels(provider: string): Promise<RawModelList> {
    // S8: provider failures arrive inside the payload ({ models: null, error }), not as a throw.
    return await this.connection.api.providers.listModels(provider) as RawModelList;
  }
  async providerOptions(options:{fresh?:boolean}={}) {
    if(options.fresh)return this.fetchProviderOptions();
    if(!this.providerCache||Date.now()-this.providerCache.at>=60000){
      const promise=this.fetchProviderOptions();this.providerCache={at:Date.now(),promise};
      void promise.catch(()=>{if(this.providerCache?.promise===promise)this.providerCache=null;});
    }
    return structuredClone(await this.providerCache.promise);
  }
  private async fetchProviderOptions() {
    const available = await this.connection.api.providers.listAvailable();
    if (available.error) throw Error(available.error);
    const {config}=await this.connection.raw.getDaemonConfig();
    // 0.18 presets: disabled configured providers still need a visible row and reason.
    const ids=[...new Set([...available.providers.map(p=>p.provider),...Object.keys(config.providers??{})])];
    return Promise.all(ids.map(async id => {
      const found=available.providers.find(p=>p.provider===id),unavailableReason=config.providers?.[id]?.enabled===false?`提供方 ${id} 未启用`:!found?`提供方 ${id} 不存在`:!found.available?`提供方 ${id} 未启用或不可用`:null;
      if(unavailableReason)return {id,modes:[],unavailableReason};
      const list = await this.connection.api.providers.listModes(id);
      if (list.error) throw Error(`${id}: ${list.error}`);
      return { id, unavailableReason:null, modes: (list.modes ?? []).map(m => ({ id: m.id, label: m.label, planning: m.colorTier === 'planning' })) };
    }));
  }

  async assertProvider(provider: string): Promise<void> {
    const {config} = await this.connection.raw.getDaemonConfig();
    if (config.providers?.[provider]?.enabled === false) throw Error(`提供方 ${provider} 未启用`);
    const result = await this.connection.api.providers.listAvailable();
    if (result.error) throw Error(`提供方状态未取得：${result.error}`);
    const found = result.providers.find(p => p.provider === provider);
    if (!found) throw Error(`提供方 ${provider} 不存在`);
    if (!found.available) throw Error(`提供方 ${provider} 未启用或不可用`);
  }
  async applyConfig(agentId: string, config: SessionConfig): Promise<{ type: string; message: string } | null> {
    if (this.connection.raw.getLastServerInfoMessage()?.features?.agentConfigApply === true) {
      return await this.connection.raw.applyAgentConfig(agentId, {
        modelId: config.model, thinkingOptionId: config.thinking, ...(config.mode !== null ? { modeId: config.mode } : {}),
      });
    }
    // §8 fallback, in this exact order; a mid-way failure means the next retry reapplies all three.
    await this.connection.raw.setAgentModel(agentId, config.model);
    await this.connection.raw.setAgentThinkingOption(agentId, config.thinking);
    if (config.mode === null) return null;
    return await this.connection.raw.setAgentMode(agentId, config.mode);
  }

  async createAgent(input: CreateInput): Promise<string> {
    const evidence = await this.transport(input.provider);
    const snapshot = await this.connection.raw.createAgent({
      config: { provider: input.provider, cwd: input.cwd, title: input.title, ...(input.model ? { model: input.model } : {}), ...(input.thinking ? { thinkingOptionId: input.thinking } : {}), ...(input.mode ? { modeId: input.mode } : {}), ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}), ...(evidence.transport !== 'non-acp' ? { providerOptions: { clientCapabilities: { terminal: false } } } : {}) },
      ...(Object.keys(input.env).length ? { env: input.env } : {}),
      idempotencyKey: input.idempotencyKey,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.parent ? { callerAgentId: input.parent } : {}),
      ...(input.labels ? { labels: input.labels } : {}),
    });
    // With no workspaceId supplied, Paseo creates a dedicated workspace. The native
    // sidebar shows its title, which otherwise defaults to the shared Git branch.
    // Finish naming before recording creation; a failed rename can safely retry the
    // same idempotent agent creation instead of leaving an indistinguishable row.
    if (snapshot.workspaceId && !input.workspaceId) await this.connection.raw.setWorkspaceTitle(snapshot.workspaceId, input.title);
    if (input.provider === 'codex' && input.fast !== undefined) await this.connection.raw.setAgentFeature(snapshot.id, 'service_tier', input.fast ? 'priority' : 'default');
    return snapshot.id;
  }

  async setFast(agentId:string,fast:boolean):Promise<void>{await this.connection.raw.setAgentFeature(agentId,'service_tier',fast?'priority':'default');}
  async transport(provider: string): Promise<TransportEvidence> {
    if (typeof this.connection.raw.getDaemonConfig !== 'function') return providerTransport(provider);
    const result = await this.connection.raw.getDaemonConfig();
    return providerTransport(provider, result.config?.providers ?? {});
  }

  async createWorkspace(cwd: string, title: string, idempotencyKey?: string): Promise<string> {
    if (idempotencyKey === undefined) return (await this.connection.api.workspaces.create({ source: { kind: 'directory', path: cwd }, title })).id;
    // C04 (0.13.2): the host (0.11.x, session.js handleWorkspaceCreation) keys workspace creation on
    // idempotencyKey. The bundled @getpaseo/client 0.8.0 schema predates that field and strips it on
    // parse, so this one request is framed exactly like sendSessionMessageOrThrow does, unparsed.
    const raw = this.connection.raw as unknown as { sendJsonMessage?: (envelope: string, type: string, message: unknown) => void };
    if (typeof raw.sendJsonMessage !== 'function') throw Error('客户端不支持工作区幂等键，未创建工作区');
    const requestId = `room-workspace-${randomUUID()}`;
    const message = { type: 'workspace.create.request', requestId, idempotencyKey, source: { kind: 'directory', path: cwd }, title };
    return await new Promise<string>((resolve, reject) => {
      const offs: (() => void)[] = [];
      const done = () => { clearTimeout(timer); for (const off of offs) off(); };
      const timer = setTimeout(() => { done(); reject(Error('timeout waiting for workspace.create.response')); }, 60_000);
      offs.push(this.connection.raw.on('workspace.create.response', (msg: { payload: { requestId: string; workspace?: { id: string } | null; error?: string | null } }) => {
        const p = msg.payload; if (p.requestId !== requestId) return; done();
        if (p.error || !p.workspace) reject(Error(p.error ?? 'The daemon did not create a workspace')); else resolve(p.workspace.id);
      }) as () => void);
      offs.push(this.connection.raw.on('rpc_error', (msg: { payload: { requestId: string; error: string } }) => {
        if (msg.payload.requestId !== requestId) return; done(); reject(Error(msg.payload.error));
      }) as () => void);
      try { raw.sendJsonMessage!('session', message.type, { type: 'session', message }); } catch (error) { done(); reject(error); }
    });
  }
  async workspaceDirectory(workspaceId: string): Promise<string | null> {
    return (await this.connection.api.workspaces.ref(workspaceId).refresh())?.workspaceDirectory ?? null;
  }
  async agentMetadata(agentId: string): Promise<(AgentBrief & SessionConfig) | null> {
    const a = (await this.connection.raw.fetchAgent(agentId))?.agent;
    if (!a) return null;
    if (a.status === 'closed' || a.archivedAt) this.observeClosed(a.id);
    const live = this.isLive(a.id);
    return { id: a.id, provider: a.provider, title: a.title, archivedAt: a.archivedAt ?? null, status: live ? a.status as AgentBrief['status'] : 'closed', rawStatus:a.status as AgentBrief['status'], activeTurnStartedAt:a.activeTurn?.startedAt??null,activeTurnId:a.activeTurn?.turnId??null, pendingWork:a.activeTurn?1:0, live,
      cwd: a.cwd, workspaceId: a.workspaceId, labels: a.labels,
      pendingPermissions: (a.pendingPermissions ?? []).map(p => ({ id: p.id, name: p.name, kind: p.kind, title: p.title ?? null })),
      fast:a.features?.find(f=>f.id==='service_tier')?.value===undefined?undefined:a.features.find(f=>f.id==='service_tier')!.value==='priority',model: a.model, thinking: a.thinkingOptionId ?? null, mode: a.currentModeId };
  }
  async listProjects(): Promise<{ id: string; root: string }[]> {
    return (await this.connection.raw.listProjects()).projects.map(p => ({ id: p.projectId, root: p.projectRootPath }));
  }
  async removeProject(projectId: string): Promise<void> {
    await this.connection.raw.removeProject(projectId);
  }
  async archiveWorkspace(workspaceId: string): Promise<void> {
    const result = await this.connection.api.workspaces.ref(workspaceId).archive();
    if (result.error) throw Error(result.error);
  }
  async contextUsage(agentId: string): Promise<number | null> {
    if (!this.isLive(agentId)) return null;
    const fetched = await this.connection.raw.fetchAgent(agentId);
    return fetched?.agent?.lastUsage?.contextWindowUsedTokens ?? null;
  }

  async send(agentId: string, text: string, messageId: string): Promise<void> {
    this.daemonEpoch();
    try {
      // No activeTurnBehavior: the room only dispatches to idle or closed sessions,
      // and the omitted field keeps the Paseo fingerprint identical on every retry.
      await this.connection.raw.sendAgentMessage(agentId, text, { messageId });
      // A deduplicated completed request also returns success while still closed.
      // Its actual turn event, when one was started, is the opening evidence.
    } catch (error) {
      const message = describe(error);
      throw new SendError(message, classifySendError(message));
    }
  }

  async waitForFinish(agentId: string, timeoutMs: number): Promise<WaitResult> {
    const r = await this.connection.raw.waitForFinish(agentId, timeoutMs);
    const final = r.final;
    return {
      status: r.status, error: r.error, lastMessage: r.lastMessage,
      permissions: (final?.pendingPermissions ?? []).map(p => ({ id: p.id, name: p.name, kind: p.kind, title: p.title ?? null })),
      usage: final?.lastUsage ?? null, agentStatus: final?.status ?? null,
    };
  }

  /** Tail pages, projected, back until `until` holds for the loaded entries or 20 pages; `reachedStart` = no older page left. */
  private async loadTail(agentId: string, until: (entries: TimelineEntry[]) => boolean): Promise<{ entries: TimelineEntry[]; reachedStart: boolean }> {
    this.requireLive(agentId);
    const timeline = this.connection.api.agents.ref(agentId).timeline;
    this.requireLive(agentId);
    let page = await timeline.refetch({ direction: 'tail', limit: 200, projection: 'projected' });
    let entries = [...(page.entries ?? [])] as TimelineEntry[];
    for (let i = 0; i < 20; i++) {
      if (until(entries) || !page.hasOlder || !page.startCursor) break;
      this.requireLive(agentId);
      page = await timeline.refetch({ direction: 'before', cursor: page.startCursor, limit: 200, projection: 'projected' });
      entries = [...(page.entries ?? []) as TimelineEntry[], ...entries];
    }
    return { entries, reachedStart: !page.hasOlder || !page.startCursor };
  }

  async readReply(agentId: string, messageId: string, since?: string | null): Promise<ReplyRead> {
    const { entries, reachedStart } = await this.loadTail(agentId, es => es.some(e => isUser(e.item, messageId)) && (!since || es.some(e => isUser(e.item, since))));
    const start = entries.findIndex(e => isUser(e.item, messageId));
    if (start < 0) return { found: false, text: '', toolCount: 0, files: [], turnId: null, userMessageFound: false };
    const turn: TimelineEntry[] = [];
    for (const entry of entries.slice(start + 1)) {
      if ((entry.item as { type?: string }).type === 'user_message') break;
      turn.push(entry);
    }
    // §9.1: the compaction scan starts at the previous room message; without one, at the session's start.
    const from = since ? entries.findIndex(e => isUser(e.item, since)) : -1;
    const scanComplete = from >= 0 || (!since && reachedStart);
    return { ...extractReply(turn), found: true, userMessageFound: true, compactions: compactionsIn(entries.slice(Math.max(0, from))), scanComplete };
  }

  async readTurn(agentId: string, turnId: string): Promise<TurnRead> {
    // Back until an entry older than the turn is loaded (its first entry is in), or the start.
    const { entries } = await this.loadTail(agentId, es => {
      const first = es.findIndex(e => e.turnId === turnId);
      return first > 0;
    });
    const turn = entries.filter(e => e.turnId === turnId);
    const hostTexts = turn.map(e => e.item as { type?: string; text?: unknown }).filter(i => i.type === 'user_message' && typeof i.text === 'string').map(i => String(i.text));
    let usage: TurnRead['usage'] = null;
    try {
      const fetched = await this.connection.raw.fetchAgent(agentId) as { agent?: { lastUsage?: { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null } } | null;
      usage = fetched?.agent?.lastUsage ?? null;
    } catch { /* usage is optional */ }
    const reply = extractReply(turn);
    return { found: turn.length > 0, hostTexts, text: reply.text, toolCount: reply.toolCount, files: reply.files, compactions: compactionsIn(turn), usage };
  }

  async readProgress(agentId: string): Promise<Record<string, unknown>[]> {
    const { entries } = await this.loadTail(agentId, () => true);
    return entries.slice(-60).map(e => e.item as Record<string, unknown>);
  }

  async cancel(agentId: string): Promise<void> {
    await this.connection.raw.cancelAgent(agentId);
  }

  async archive(agentId: string): Promise<void> {
    await this.connection.api.agents.ref(agentId).archive();
    this.observeClosed(agentId);
  }
}

interface TimelineEntry { item: unknown; turnId?: string | null; seqStart?: number }

/**
 * The reply of one turn: every assistant text plus plan submissions, tool calls counted, files
 * touched. The one reading of a turn — room replies and native turns (R238) use it alike.
 */
export function extractReply(turn: readonly TimelineEntry[]): { text: string; finalText: string | null; toolCount: number; files: string[]; turnId: string | null } {
  const texts: string[] = [];
  const plans: string[] = [];
  const calls = new Set<string>();
  const files = new Set<string>();
  let turnId: string | null = null;
  let finalText: string | null = null;
  for (const entry of turn) {
    const item = entry.item as Record<string, unknown>;
    if (item.type === 'user_message') continue;
    turnId = turnId ?? (entry.turnId ?? null);
    if (item.type === 'assistant_message' && typeof item.text === 'string') { texts.push(item.text); finalText = item.text; }
    if (item.type === 'tool_call') {
      finalText = null;
      calls.add(String(item.callId ?? `${entry.seqStart}`));
      const detail = (item.detail ?? {}) as Record<string, unknown>;
      for (const key of PATH_KEYS) if (typeof detail[key] === 'string') files.add(detail[key] as string);
      if (Array.isArray(detail.filePaths)) for (const f of detail.filePaths) if (typeof f === 'string') files.add(f);
      // Plan-mode sessions (Claude Plan, Kimi Plan) hand in their written answer as the plan of a
      // plan-exit request. Declining the exit keeps the text, so it counts as part of the reply.
      const input = (detail.input ?? {}) as Record<string, unknown>;
      const plan = detail.type === 'plan' && typeof detail.text === 'string' ? detail.text : typeof input.plan === 'string' ? input.plan : null;
      if (plan && !plans.includes(plan)) plans.push(plan);
    }
  }
  const text = [...texts, ...plans.map(plan => `【计划提交】\n${plan}`)].join('\n\n').trim();
  return { text, finalText, toolCount: calls.size, files: [...files].slice(0, 200), turnId };
}

/** §9.1: completed compaction items (a `loading` one is not a compaction yet). */
export function compactionsIn(entries: readonly TimelineEntry[]): CompactionItem[] {
  const out: CompactionItem[] = [];
  for (const entry of entries) {
    const item = entry.item as { type?: string; status?: string; trigger?: string; preTokens?: number };
    if (item?.type !== 'compaction' || item.status !== 'completed' || typeof entry.seqStart !== 'number') continue;
    out.push({ seq: entry.seqStart, turnId: entry.turnId ?? null, trigger: item.trigger === 'auto' || item.trigger === 'manual' ? item.trigger : null, preTokens: typeof item.preTokens === 'number' ? item.preTokens : null });
  }
  return out;
}

function isUser(item: unknown, messageId: string): boolean {
  const i = item as { type?: string; messageId?: string; clientMessageId?: string };
  return i?.type === 'user_message' && (i.messageId === messageId || i.clientMessageId === messageId);
}

/**
 * Test mode (data/defaults.json debug.injectSendError, overridable in the user config):
 * a send whose participant label or messageId matches a key fails with the configured
 * Paseo error instead of reaching the daemon. Used for the R5 screenshots and smoke tests.
 */
export class InjectingAdapter implements RoomAdapter {
  private readonly inner: RoomAdapter;
  private readonly rules: () => Record<string, string> | null;
  private readonly labelFor: (messageId: string) => string | null;
  constructor(inner: RoomAdapter, rules: () => Record<string, string> | null, labelFor: (messageId: string) => string | null) {
    this.inner = inner; this.rules = rules; this.labelFor = labelFor;
  }
  connected() { return this.inner.connected(); }
  listAgents(options?:{fresh?:boolean}) { return this.inner.listAgents(options); }
  listModels(provider: string) { return this.inner.listModels(provider); }
  applyConfig(agentId: string, config: SessionConfig) { return this.inner.applyConfig(agentId, config); }
  createAgent(input: CreateInput) { return this.inner.createAgent(input); }
  waitForFinish(agentId: string, timeoutMs: number) { return this.inner.waitForFinish(agentId, timeoutMs); }
  readReply(agentId: string, messageId: string, since?: string | null) { return this.inner.readReply(agentId, messageId, since); }
  readTurn(agentId: string, turnId: string) { return this.inner.readTurn(agentId, turnId); }
  cancel(agentId: string) { return this.inner.cancel(agentId); }
  archive(agentId: string) { return this.inner.archive(agentId); }
  async send(agentId: string, text: string, messageId: string): Promise<void> {
    const rules = this.rules();
    if (rules) {
      const label = this.labelFor(messageId);
      const hit = Object.entries(rules).find(([key]) => key === messageId || (label !== null && key === label) || key === '*');
      if (hit) throw new SendError(`${hit[1]} (injected by debug.injectSendError)`, classifySendError(hit[1]));
    }
    return this.inner.send(agentId, text, messageId);
  }
}
