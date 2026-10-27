// Event-sequence fixtures for the one room (任务单 v4 §7 离线回放). A fixture writes the same
// lines the engine writes, in the same order, and folds them with the real reducer; packages come
// from shared/core/context.ts, so a test reads exactly what a participant would receive.
import type { AttachMode, ContextSettings, EventDraft, RoomEvent } from '../../shared/core/record.ts';
import { finalizeEvent, messageIdFor, ROOM_PROTOCOL } from '../../shared/core/record.ts';
import { foldEvents, participant, type RoomState } from '../../shared/core/state.ts';
import { activePins, askOrdinal, batchForHostMessage, conversationEntries, CONTEXT_DEFAULTS, currentSummary, nextPinId, rebuildPackage, sayPackage, SUMMARY_ID, type SayOutcome } from '../../shared/core/context.ts';

export const TASK = '回答主持人的问题。';

export interface FixtureParticipant { provider: string; mode?: string | null; model?: string | null; thinking?: string | null; label?: string }

export class RoomFixture {
  readonly events: RoomEvent[] = [];
  private clock = Date.parse('2026-09-14T00:00:00.000Z');
  readonly roomId = '11111111-2222-4333-8444-555555555555';

  constructor(options: { participants: FixtureParticipant[]; shortName?: string; projectDir?: string; context?: Partial<ContextSettings>; askLimit?: number; tokenBudget?: number }) {
    const aliases = ['甲', '乙', '丙', '丁', '戊', '己'];
    this.push({
      event: 'room_created', template: 'room', protocol: ROOM_PROTOCOL, template_version: 1, prompt_version: 1, short_name: options.shortName ?? 'room-test-fx',
      project_dir: options.projectDir ?? 'D:\\work\\_room-test\\fx', record_dir: 'D:\\work\\_room-test\\fx\\输出', plugin_version: '0.3.0',
      participants: options.participants.map((p, i) => ({ participant_id: `p${i + 1}`, provider: p.provider, model: p.model ?? null, mode: p.mode ?? null, thinking: p.thinking ?? null, role: null, label: p.label ?? p.provider, write: 'readonly', resume: 'native', env: {}, alias: aliases[i] })),
      recorder: { provider: 'grok', model: null, mode: null, label: 'Grok', write: 'direct', resume: 'native', env: {} },
      settings: {
        guards: { discussion_turn_ms: 600000, sheet_turn_ms: 3600000, implement_turn_ms: 7200000, verify_turn_ms: 3600000, rework_limit: 2, token_budget: options.tokenBudget ?? 600000, ask_limit: options.askLimit ?? 30 },
        rebuild_max_chars: 60000, required_sheet_sections: [], context: { ...CONTEXT_DEFAULTS, ...(options.context ?? {}) }, default_mode: 'auto',
      },
    });
    this.push({ event: 'stage_entered', stage: 'talk', reason: 'fixture', stage_run_id: 'talk-1' });
  }

  push(draft: EventDraft): RoomEvent {
    this.clock += 1000;
    const event = finalizeEvent(draft, this.roomId, this.events.length + 1, new Date(this.clock).toISOString());
    this.events.push(JSON.parse(JSON.stringify(event)) as RoomEvent);
    return event;
  }

  get state(): RoomState { return foldEvents(this.events); }
  get lastSeq(): number { return this.events.length; }

  /** 0.9 (R233): the default recipient. */
  setTarget(target: string): void {
    this.push({ event: 'target_changed', target, request_id: `fx-${this.lastSeq + 1}` });
  }

  /** 0.9 (R233): 「问问另一家」 — one recipient, `fill` picks the attach mode (fill = auto, blind = none). */
  consult(pid: string, text: string, fill: 'fill' | 'blind' = 'fill'): { hostSeq: number; batchId: string } {
    return this.ask([pid], text, fill === 'fill' ? 'auto' : 'none', [], { consult: true, fill });
  }

  /** host_message + batch_opened. The batch id is `b<host seq>`, like the engine's. */
  ask(to: string[], text: string, mode: AttachMode = 'auto', quote: number[] = [], extra: { consult?: boolean; fill?: 'fill' | 'blind' } = {}): { hostSeq: number; batchId: string } {
    const host = this.push({ event: 'host_message', kind: 'task', to, text, attachments: [], ...(extra.consult ? { consult: true } : {}), ...(extra.fill ? { fill: extra.fill } : {}) });
    const batchId = `b${host.seq}`;
    this.push({ event: 'batch_opened', batch_id: batchId, host_message_seq: host.seq, to, mode, quote_seqs: quote });
    return { hostSeq: host.seq, batchId };
  }

  cc(to: string[], text: string): number {
    return this.push({ event: 'host_message', kind: 'cc', to, text, attachments: [] }).seq;
  }

  pin(sourceSeq: number): string {
    const id = nextPinId(this.state);
    this.push({ event: 'pin_changed', pin_id: id, action: 'pin', source_seq: sourceSeq, replaces: null });
    return id;
  }

  unpin(pinId: string): void {
    const pin = this.state.pins.find(p => p.id === pinId)!;
    this.push({ event: 'pin_changed', pin_id: pinId, action: 'unpin', source_seq: pin.sourceSeq, replaces: null });
  }

  replacePin(pinId: string, sourceSeq: number): string {
    const id = nextPinId(this.state);
    this.push({ event: 'pin_changed', pin_id: id, action: 'replace', source_seq: sourceSeq, replaces: pinId });
    return id;
  }

  /** What `sayPackage` returns for one recipient if the batch froze now (nothing is written). */
  preview(batchId: string, participantId: string, options: { cutoffSeq?: number } = {}): SayOutcome {
    const s = this.state;
    const batch = s.batches.find(b => b.id === batchId)!;
    const snapshot = batch.frozen
      ? { cutoffSeq: batch.frozen.cutoffSeq, summaryRevision: batch.frozen.summary?.revision ?? null, pins: batch.frozen.pins }
      : { cutoffSeq: options.cutoffSeq ?? s.lastSeq, summaryRevision: currentSummary(s)?.revision ?? null, pins: activePins(s).map(p => ({ pin_id: p.id, version: p.version })) };
    return sayPackage({ state: s, participantId, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(s, batch), skipSummary: batch.skipSummary }, snapshot, task: TASK });
  }

  /** batch_frozen, then one dispatch_queued per recipient carrying the package and its manifest. */
  freeze(batchId: string): Record<string, { messageId: string; text: string; outcome: SayOutcome }> {
    const s = this.state;
    const batch = s.batches.find(b => b.id === batchId)!;
    const cutoffSeq = s.lastSeq;
    const summary = currentSummary(s);
    const pins = activePins(s).map(p => ({ pin_id: p.id, version: p.version }));
    const outcomes = Object.fromEntries(batch.to.map(pid => [pid, sayPackage({ state: s, participantId: pid, batch: { hostSeq: batch.hostSeq, mode: batch.mode, quoteSeqs: batch.quoteSeqs, ordinal: askOrdinal(s, batch) }, snapshot: { cutoffSeq, summaryRevision: summary?.revision ?? null, pins }, task: TASK })]));
    for (const outcome of Object.values(outcomes)) if (outcome.kind !== 'package') throw new Error(`freeze ${batchId}: ${JSON.stringify(outcome)}`);
    this.push({ event: 'batch_frozen', batch_id: batchId, cutoff_seq: cutoffSeq, summary: summary ? { summary_id: summary.summaryId, revision: summary.revision } : null, pins });
    const out: Record<string, { messageId: string; text: string; outcome: SayOutcome }> = {};
    for (const pid of batch.to) {
      const outcome = outcomes[pid] as Extract<SayOutcome, { kind: 'package' }>;
      out[pid] = { ...this.queue(pid, batchId, outcome.text, outcome.context, outcome.ccSeqs), outcome };
    }
    return out;
  }

  queue(pid: string, batchId: string | null, text: string, context: Extract<SayOutcome, { kind: 'package' }>['context'] | null, ccSeqs: number[] = [], kind: 'say' | 'rebuild' = 'say'): { messageId: string; text: string } {
    const seq = this.lastSeq + 1;
    const messageId = messageIdFor(this.roomId, seq);
    const p = participant(this.state, pid)!;
    this.push({ event: 'dispatch_queued', participant_id: pid, messageId, kind, delivery: 'default', round: null, counts_round: false, text, cc_seqs: ccSeqs, provider: p.provider, model: null, mode: p.mode, template_version: 1, prompt_version: 1, batch_id: batchId, context });
    return { messageId, text };
  }

  private open(pid: string, phases: string[]) {
    const s = this.state;
    const p = participant(s, pid)!;
    return p.dispatches.map(seq => s.dispatches[seq]).filter(d => phases.includes(d.phase)).sort((a, b) => a.seq - b.seq)[0];
  }

  accept(pid: string): string {
    const d = this.open(pid, ['queued']);
    if (!d) throw new Error(`${pid} has nothing queued`);
    this.push({ event: 'dispatch_accepted', participant_id: pid, messageId: d.messageId, delivery_state: 'accepted' });
    for (const cc of d.ccSeqs) this.push({ event: 'delivered', participant_id: pid, messageId: d.messageId, cc_seq: cc, delivery_state: 'accepted' });
    return d.messageId;
  }

  unknown(pid: string): string {
    const d = this.open(pid, ['queued']);
    this.push({ event: 'dispatch_unknown', participant_id: pid, messageId: d.messageId, error: 'agent_request_outcome_unknown' });
    return d.messageId;
  }

  reply(pid: string, text: string, files: string[] = []): number {
    const d = this.open(pid, ['accepted', 'waiting']);
    if (!d) throw new Error(`${pid} has no accepted dispatch`);
    return this.push({ event: 'turn_completed', participant_id: pid, messageId: d.messageId, text, tools: { count: files.length, files }, parse: { ok: true, fields: {} }, usage: { tokens: 10, source: 'reported' }, run_ms: 1000, wait_ms: 0 }).seq;
  }

  /** Accept and answer every open dispatch of a batch, in recipient order. */
  answer(batchId: string, texts: Record<string, string>): Record<string, number> {
    const batch = this.state.batches.find(b => b.id === batchId)!;
    const out: Record<string, number> = {};
    for (const pid of batch.to) this.accept(pid);
    for (const pid of batch.to) out[pid] = this.reply(pid, texts[pid] ?? `${pid} 的回答`);
    return out;
  }

  summary(throughSeq: number, text: string, options: { author?: 'recorder' | 'host'; reason?: 'extend' | 'correct'; note?: string } = {}): number {
    const s = this.state;
    const previous = currentSummary(s);
    const inputSeqs = conversationEntries(s).filter(e => e.seq > (previous?.throughSeq ?? 0) && e.seq <= throughSeq).map(e => e.seq);
    return this.push({ event: 'summary_revision', summary_id: SUMMARY_ID, revision: (previous?.revision ?? 0) + 1, through_seq: throughSeq, text, author: options.author ?? 'recorder', reason: options.reason ?? 'extend', note: options.note ?? '', input_seqs: options.reason === 'correct' ? [] : inputSeqs, input_sha256: 'fixture' }).seq;
  }

  rebuild(pid: string, batchId: string): { text: string; context: NonNullable<Extract<SayOutcome, { kind: 'package' }>['context']> } {
    const s = this.state;
    const batch = s.batches.find(b => b.id === batchId)!;
    const snapshot = { cutoffSeq: batch.frozen!.cutoffSeq, summaryRevision: batch.frozen!.summary?.revision ?? null, pins: batch.frozen!.pins };
    const pack = rebuildPackage(s, pid, snapshot, { hostSeq: batch.hostSeq }, { rules: participant(s, pid)?.systemPromptVersion ? null : TASK });
    this.push({ event: 'participant_rebuilt', participant_id: pid, agent_id: `agent-${pid}-2`, old_agent_id: `agent-${pid}`, new_agent_id: `agent-${pid}-2`, messages: pack.messages, omitted: pack.omitted, chars: pack.text.length });
    this.queue(pid, batchId, pack.text, pack.context, [], 'rebuild');
    return { text: pack.text, context: pack.context };
  }

  hostSeqOf(batchId: string): number { return this.state.batches.find(b => b.id === batchId)!.hostSeq; }
  batchOf(hostSeq: number) { return batchForHostMessage(this.state, hostSeq); }
}
