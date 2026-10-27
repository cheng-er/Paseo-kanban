import type { AgentBrief } from './adapter/paseo.ts';
import { ControllerService } from './controller.ts';
import { currentRound } from '../shared/core/controller.ts';
import { SendQueue } from './send-queue.ts';
import { recordScan } from './heartbeat-metrics.ts';

/** Owns observation and scheduling; all decisions about task quality belong to the model. */
export class ControllerEngine {
  private readonly service: ControllerService;
  private readonly queue = new SendQueue();
  private release: (() => Promise<void>) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** C08 (0.13.2): the scan in progress, and whether an update arrived while it ran. */
  private scanning: Promise<void> | null = null;
  private dirty = false;
  static readonly FALLBACK_MS = 1000;
  private stopped = false;
  private recoveryAt = 0;
  private captures = new Map<string, { at: number; promise: Promise<void> }>();
  constructor(service: ControllerService) { this.service = service; }
  async start(): Promise<void> {
    this.service.recordsLoaded();
    const scan=()=>this.tick().catch(error=>this.service.reportError(error));
    this.release = await this.service.adapter.observeAgents({
      snapshot: agents => this.queue.run('observation', async () => { if (this.stopped) return; await this.service.restore(agents); await this.drive(agents); }),
      update: scan,
      reconciled: scan,
      error: reason => this.service.observationLost(reason),
      waiting:(id,wait,at)=>this.service.providerWaiting(id,wait,at),
      activity: async (id, action, at, compaction) => { if (this.stopped) return; await this.service.activity(id, action, at); if (compaction) this.service.onCompaction(id); this.capture(id); },
      subagent: (id, call, at) => { if (!this.stopped) this.service.subagentObserved(id, call, at); },
      todo: (id, call, at) => { if (!this.stopped) this.service.todoObserved(id, call, at); },
    });
    this.arm();
  }
  /** The fallback scan is timed from the last completed scan, so a slow host never builds a queue. */
  private arm(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.tick().catch(error => this.service.reportError(error)); }, ControllerEngine.FALLBACK_MS);
    this.timer.unref?.();
  }
  async stop(): Promise<void> {
    this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null;
    this.service.observationLost('插件停止观察，任务线照常运行');
    await this.release?.(); this.release = null;
    await Promise.allSettled([...this.captures.values()].map(c => c.promise));
  }
  /**
   * C08 (0.13.2): ticks coalesce. While a scan runs, further ticks only mark it dirty and share its
   * promise; when it finishes, at most one more scan runs for everything that arrived meanwhile.
   */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.scanning) { this.dirty = true; return this.scanning; }
    const run = (async () => {
      let failure: unknown = null;
      try {
        do {
          this.dirty = false;
          try { await this.scan(); } catch (error) { failure ??= error; }
        } while (this.dirty && !this.stopped);
      } finally { this.scanning = null; this.arm(); }
      if (failure) throw failure;
    })();
    this.scanning = run;
    return run;
  }
  private scan(): Promise<void> { return this.queue.run('observation', async () => {
    // O08: the heartbeat reports the slowest background scan of the period.
    const started = performance.now();
    try {
    if (this.stopped) return;
    this.service.flushActivity();
    const health = this.service.health();
    if (!health.ready && health.phase === 'connection_ready' && this.service.adapter.connected() && Date.now() - this.recoveryAt >= 5000) {
      this.recoveryAt = Date.now(); await this.service.restore();
    }
    if (this.service.health().ready) await this.drive(await this.service.adapter.listAgents());
    } finally { recordScan(performance.now() - started); }
  }); }
  private capture(id: string): void {
    for (const room of this.service.store.rooms.values()) for (const line of room.state.controller?.lines ?? []) {
      const round = currentRound(line); if (room.state.closed || line.done || round?.agentId !== id || !['running', 'permission'].includes(round.phase)) continue;
      const key = `${room.id}/${line.id}/${round.n}`, previous = this.captures.get(key);
      if (previous && Date.now() - previous.at < 10000) continue;
      const promise = this.service.captureOwnership(room, line, round).catch(error => this.service.reportError(`进程归属暂未核对：${error instanceof Error ? error.message : String(error)}`, room.id));
      this.captures.set(key, { at: Date.now(), promise });
    }
  }
  private async drive(agents: Map<string, AgentBrief>): Promise<void> {
    const watched = new Set<string>();
    for (const room of this.service.store.rooms.values()) {
      const c = room.state.controller; if (!c || room.readOnlyReason) continue;
      // 0.14.3 r1 (RV03): archive failures are isolated per room — one broken room can't starve the rest.
      // r2: the failed room itself also continues — a broken archiver must not skip its observation.
      // O07: a closed room with no unfinished archive intent has nothing left to archive.
      const pendingArchives=(c.archives??[]).some(a=>a.status!=='success'&&a.status!=='failed');
      try { if(!room.state.closed||pendingArchives) await this.service.sessionArchiver.run(room); } catch (error) { this.service.reportError(error, room.id); }
      // r3 (R2-05): the archive attempt itself can turn the room read-only (a failed ledger write);
      // re-check before running any other side-effecting step for it.
      if(room.readOnlyReason)continue;
      // C06 (0.13.2): leftover project claims are retried on their own backoff, closed rooms included.
      try { if (this.service.projectCleanup.due(room)) await this.service.resources.run('resources', () => this.service.projectCleanup.sweep(room, { fresh: false })); } catch (error) { this.service.reportError(error, room.id); }
      if(room.state.closed)continue;
      try {
      this.service.repairNotices(room);
      this.service.reconcilePermissions(room,agents);
      if (c.closeIntent) { await this.service.finishRoom(room, c.closeIntent.archive); continue; }
      if (c.agentId && agents.get(c.agentId)?.archivedAt) this.service.onArchived(c.agentId);
      if (c.agentId && this.service.adapter.isLive(c.agentId) && agents.get(c.agentId)?.status === 'running') watched.add(c.agentId);
      for (const line of c.lines) {
        const round = currentRound(line); if (line.done || !round?.agentId || !round.sent || round.aborted || ['interrupted', 'canceled', 'stopped', 'queued', 'delivered'].includes(round.phase)) continue;
        const agent = agents.get(round.agentId);
        if (!agent || !this.service.adapter.isLive(round.agentId)) continue;
        if (agent.status === 'running') { watched.add(agent.id); this.capture(agent.id); }
        if (agent.pendingPermissions.length) this.service.attention(room, line, round, 'permission', agent.pendingPermissions.map(p => p.id).sort().join(','));
        else if (agent.status === 'error') { this.service.attention(room, line, round, 'error', 'error'); await this.service.checkRound(room, line, round, 'error'); }
        else if (agent.status === 'idle'&&!agent.activeTurnId&&!agent.pendingWork) await this.service.checkRound(room, line, round, 'idle');
        else if (agent.status === 'running' && round.phase === 'permission') room.append({ event: 'round_progress', line_id: line.id, round: round.n, phase: 'running', action: round.action });
      }
      this.service.reconcileControllerSilence(room,agents);
      this.service.reconcileQuiet(room);
      this.service.reconcileStage(room);
      } catch (error) { this.service.reportError(error, room.id); }
      // B03: delivery has its own try, so one failing step above (for example unreadable settings) cannot
      // leave the host's messages and reports queued behind it.
      try { await this.service.deliver(room, { agents }); } catch (error) { this.service.reportError(error, room.id); }
    }
    await this.service.adapter.watchRunning([...watched]);
  }
}
