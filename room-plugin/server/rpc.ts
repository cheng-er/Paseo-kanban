import {requestFingerprint} from '../shared/core/client-cache.ts';
// RPC handlers: validate, write JSONL, return. Every state-changing call carries a
// requestId; a repeated id returns the first result without running again, also
// after a restart (the id is stored on the events it produced).
import fs from 'node:fs';
import path from 'node:path';
import type { RpcInput } from '@getpaseo/plugin';
import type { actRpc, archiveRpc, createRpc, draftClearRpc, draftGetRpc, draftPutRpc, exportRpc, getRpc, modelsRpc, packageRpc, previewRpc, reopenRpc } from '../shared/contracts.ts';
import { buildLegacyView, buildTalkView, summarizeRoom } from '../shared/core/view.ts';
import { briefParts } from '../shared/core/brief.ts';
import type { SayOutcome } from '../shared/core/context.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { batchById, participant, sessions } from '../shared/core/state.ts';
import type { ModelListView } from '../shared/core/models.ts';
import { ActionError, RoomService, type CreateSpec } from './engine.ts';
import { archiveError, readArchive, readPrefs, roomsDir, setArchived, sha256, writeAtomic } from './store.ts';
import { dataHome } from './config.ts';
import type { ControllerRpc } from './controller-rpc.ts';
import { clearDraft, clearDraftChecked, clearDraftForAction, draftVersion, FORM_FOR_ACTION, putDraft, readDraft } from './drafts.ts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** W1: how long an act that closes the room waits for the close before replying (the RPC limit is 30 s). */
const CLOSE_REPLY_MS = 20_000;
/**
 * O08: the seq of the last complete (newline-terminated) ledger record, read from a tail window.
 * The health check must not read and split the whole room.jsonl; a torn trailing line is ignored.
 * A record has no length limit (controller_turn.host_text), so when the window cannot hold the last
 * record it doubles until the record is found or the window reaches the start of the file.
 */
function lastLedgerSeq(file:string):number|null{
 let fd:number;
 try{fd=fs.openSync(file,'r');}catch{return null;}
 try{
  const size=fs.fstatSync(fd).size;
  for(let window=64*1024;;window*=2){
   const start=Math.max(0,size-window),buffer=Buffer.alloc(size-start);
   if(buffer.length)fs.readSync(fd,buffer,0,buffer.length,start);
   const text=buffer.toString('utf8');
   let end=text.lastIndexOf('\n');
   if(end<0){if(start===0)return null;continue;}
   while(end>0){
    const begin=text.lastIndexOf('\n',end-1)+1,line=text.slice(begin,end);
    if(line.trim()){
     // The first line in the window may start mid-record; grow instead of parsing a cut line.
     if(begin===0&&start>0)break;
     try{const seq=JSON.parse(line)?.seq;return Number.isInteger(seq)?seq:null;}catch{return null;}
    }
    end=begin-1;
   }
   if(start===0)return null;
  }
 }catch{return null;}finally{fs.closeSync(fd);}
}

export class RoomRpc {
  private readonly service: RoomService;
  private readonly workerStatus: () => string;
  private readonly running = new Map<string, Promise<unknown>>();
  private readonly done = new Map<string, unknown>();
  private readonly fingerprints=new Map<string,string>();
  private readonly requestRooms=new Map<string,string|null>();

  private readonly controller?: ControllerRpc;
  constructor(service: RoomService, workerStatus: () => string, controller?: ControllerRpc) {
    this.controller = controller;
    this.service = service;
    this.workerStatus = workerStatus;
  }

  private async once<T>(requestId: string, run: () => T | Promise<T>, persisted: () => T | null): Promise<T & { duplicate: boolean }> {
    if (this.done.has(requestId)) return { ...(this.done.get(requestId) as T), duplicate: true };
    const found = persisted();
    if (found) return { ...found, duplicate: true };
    const inFlight = this.running.get(requestId);
    if (inFlight) return { ...((await inFlight) as T), duplicate: true };
    const promise = (async () => run())();
    this.running.set(requestId, promise);
    try {
      const result = await promise;
      this.done.set(requestId, result);
      if(this.done.size>2000){const oldest=this.done.keys().next().value!;this.done.delete(oldest);this.fingerprints.delete(oldest);this.requestRooms.delete(oldest);}
      return { ...result, duplicate: false };
    } finally {
      this.running.delete(requestId);
    }
  }

  requestResult(roomId:string|undefined,requestId:string,fingerprint:string){
    const hash=sha256(fingerprint),rooms=roomId?[this.service.store.get(roomId)]:[...this.service.store.rooms.values()];
    const room=rooms.find(r=>r?.events.some(e=>e.request_id===requestId));
    const receipt=room?.events.find(e=>e.event==='rpc_completed'&&e.request_id===requestId);
    if(receipt?.event==='rpc_completed'){if(receipt.fingerprint!==hash)throw Error('原请求编号的参数不一致');return {status:'completed' as const,reply:{...receipt.reply},error:null};}
    if(this.requestRooms.has(requestId)&&this.requestRooms.get(requestId)!==(roomId??null))throw Error('原请求编号的房间不一致');
    if(this.fingerprints.has(requestId)&&this.fingerprints.get(requestId)!==hash)throw Error('原请求编号的参数不一致');
    if(this.running.has(requestId))return {status:'in-progress' as const,reply:null,error:null};
    if(this.done.has(requestId))return {status:'completed' as const,reply:this.done.get(requestId) as Record<string,unknown>,error:null};
    return {status:room?'partial' as const:'missing' as const,reply:null,error:null};
  }
  private registerFingerprint(requestId:string,fingerprint:string,roomId?:string){const hash=sha256(fingerprint),prior=this.fingerprints.get(requestId),receipt=[...this.service.store.rooms.values()].flatMap(r=>r.events).find(e=>e.event==='rpc_completed'&&e.request_id===requestId);if(receipt?.event==='rpc_completed'&&(receipt.fingerprint!==hash||roomId!==undefined&&receipt.room_id!==roomId)||prior&&prior!==hash)throw Error('原请求编号的参数或房间不一致');if(this.requestRooms.has(requestId)&&this.requestRooms.get(requestId)!==(roomId??null))throw Error('原请求编号的房间不一致');this.fingerprints.set(requestId,hash);this.requestRooms.set(requestId,roomId??null);return hash;}

  private async debugDelay(): Promise<void> {
    const ms = this.service.catalog.defaults.debug.rpcDelayMs;
    if (ms > 0) await sleep(ms);
  }

  catalog() {
    const c = this.service.catalog;
    const room = c.templates.room;
    return {
      templates: { room: room ? { ok: true, name: room.name, minParticipants: room.minParticipants, maxParticipants: room.maxParticipants, body: room.body } : { ok: false, error: c.templateErrors.room ?? '未加载' } },
      capabilities: c.capabilities, capabilitiesError: c.capabilitiesError,
      defaults: { guards: c.defaults.guards, context: c.defaults.context, recordDirTemplate: c.defaults.recordDirTemplate, dataHome: dataHome(), timezone: c.defaults.timezone, ui: c.defaults.ui, rpcDelayMs: c.defaults.debug.rpcDelayMs },
      prefs: { finishSessions: readPrefs().finishSessions ?? 'archive' },
      loadedAt: c.loadedAt,
    };
  }

  list() {
    const archived = readArchive();
    const rooms = [...this.service.store.rooms.values()]
      .map(r => {
        const summary = { ...(r.state.controller && this.controller ? this.controller.summary(r.id) : summarizeRoom(r.state, this.service.catalog.capabilities)), archivedAt: archived[r.id] ?? null };
        return this.service.faults.has(r.id) ? { ...summary, waitingFor: '项目目录缺失' } : summary;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (archiveError) this.service.log(`archive.json unreadable: ${archiveError}`);
    return { rooms, loadErrors: this.service.store.loadErrors, worker: this.workerStatus(), templateErrors: this.service.catalog.templateErrors as Record<string, string>, archiveError };
  }

  async get(input: RpcInput<typeof getRpc>) {
    const room = this.service.store.get(input.roomId);
    if (!room) return { view: null, error: '房间不存在', worker: this.workerStatus() };
    if (room.state.controller) { const result = this.controller ? await this.controller.get(room.id) : { view: null, error: '总控引擎未注册', worker: this.workerStatus() }; return { ...result, view: result.view as unknown as Record<string, unknown> | null }; }
    const now = new Date().toISOString();
    const ui = this.service.catalog.defaults.ui;
    const archivedAt = readArchive()[room.id] ?? null;
    const fault = this.service.faults.get(room.id) ?? null;
    if (!room.state.protocol) {
      const view = { ...buildLegacyView(room.state, this.service.catalog.capabilities, now, ui.displayChars), archivedAt, loadError: fault };
      return { view: view as unknown as Record<string, unknown>, error: null, worker: this.workerStatus() };
    }
    // 0.8 (R207): config labels and 「跟随默认」 resolve against the live lists — one fetch per
    // provider the room uses; a fetch failure degrades to raw ids, never a broken view.
    const models = new Map<string, ModelListView>();
    await Promise.all([...new Set(sessions(room.state).map(p => p.provider))].map(async pr => models.set(pr, await this.service.providerModels(pr))));
    const view = buildTalkView(room.state, this.service.catalog.capabilities, id => this.service.liveStatus(id), now, ui.displayChars, models);
    view.archivedAt = archivedAt;
    // 0.10 (R408): 资料 · 项目简报 shows the file as written, while it is still what the last brief_written recorded.
    const brief = room.state.briefs.at(-1);
    if (view.brief && brief) {
      try {
        const bytes = fs.readFileSync(brief.path);
        if (sha256(bytes) === brief.sha256) {
          const parts = briefParts(bytes.toString('utf8'));
          view.brief.text = parts.body;
          view.brief.change = parts.change;
        }
      } catch { /* missing — the next load writes it again */ }
    }
    if (fault) {
      // Nothing can be written for this room right now; say so instead of offering actions that would fail.
      view.loadError = fault;
      view.banners.unshift({ key: 'fault', seq: null, tone: 'block', title: '房间暂时不能操作', text: fault, participantId: null, actions: [] });
      view.composer = { ...view.composer, enabled: false, reason: fault };
    }
    return { view: view as unknown as Record<string, unknown>, error: null, worker: this.workerStatus() };
  }

  /** R201: a fresh model list per request; failures come back as an empty list plus the reason. */
  async models(input: RpcInput<typeof modelsRpc>) {
    return await this.service.providerModels(input.provider);
  }

  async create(input: RpcInput<typeof createRpc>) {
    const fingerprint=this.registerFingerprint(input.requestId,requestFingerprint('create',input.spec as unknown as Record<string,unknown>,0,{draftVersion:input.draftVersion}));
    const prior=this.requestResult(undefined,input.requestId,requestFingerprint('create',input.spec as unknown as Record<string,unknown>,0,{draftVersion:input.draftVersion}));if(prior.status==='completed')return {...prior.reply,duplicate:true} as unknown as {ok:boolean;roomId:string|null;recordDir:string|null;error:string|null;code:string|null;duplicate:boolean};
    const result = await this.once(input.requestId, async () => {
      try {
        const spec = { ...(input.spec as CreateSpec), requestId: input.requestId };
        // R202: check model+thinking against the live lists before any event lands.
        const checks = await this.service.checkCreateConfig(spec);
        const room = this.service.createRoom(spec, checks);
        // R94: only the window whose draft version was submitted gets its draft cleared.
        // R102: create always clears new-room, so a submitted-but-stale version is worth logging.
        if (input.draftVersion !== undefined && input.draftVersion === draftVersion('new-room')) clearDraft('new-room', undefined, line => this.service.log(line));
        else if (input.draftVersion !== undefined) this.service.log('草稿版本不符，未清 new-room');
        return { ok: true, roomId: room.id, recordDir: room.recordDir, error: null, code: null };
      } catch (error) {
        return { ok: false, roomId: null, recordDir: null, error: error instanceof Error ? error.message : String(error), code: error instanceof ActionError ? error.code : 'error' };
      }
    }, () => {
      for (const r of this.service.store.rooms.values()) if (r.state.requestIds[input.requestId] !== undefined) return { ok: true, roomId: r.id, recordDir: r.recordDir, error: null, code: null };
      return null;
    });
    if(result.ok&&result.roomId){const room=this.service.store.get(result.roomId)!;if(!room.events.some(e=>e.event==='rpc_completed'&&e.request_id===input.requestId))room.append({event:'rpc_completed',request_id:input.requestId,action:'create',fingerprint,reply:{...result}});}
    await this.debugDelay();
    return result;
  }

  async act(input: RpcInput<typeof actRpc>) {
    const fingerprint=this.registerFingerprint(input.requestId,requestFingerprint(input.action,input.payload??{},input.baseSeq??null,{draftVersion:input.draftVersion}),input.roomId),prior=this.requestResult(input.roomId,input.requestId,requestFingerprint(input.action,input.payload??{},input.baseSeq??null,{draftVersion:input.draftVersion}));if(prior.status==='completed')return {...prior.reply,duplicate:true} as unknown as {ok:boolean;seq:number|null;error:string|null;code:string|null;duplicate:boolean};
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, seq: null, error: '房间不存在', code: 'not_found', duplicate: false };
    let result:{ok:boolean;seq:number|null;error:string|null;code:string|null;duplicate:boolean} = await this.once(input.requestId, async () => {
      let seq: number;
      try {
        // R203/R204: participant_config and task_start are async — the model list is fetched
        // for validation first. Everything else stays synchronous.
        seq = input.action === 'participant_config'
          ? (await this.service.actConfig(room, input.payload ?? {}, input.requestId)).seq
          : input.action === 'task_start'
            ? (await this.service.actTaskStart(room, input.payload ?? {}, input.requestId)).seq
            : this.service.act(room, input.action, input.payload ?? {}, input.requestId, input.baseSeq ?? null).seq;
      } catch (error) {
        return { ok: false, seq: null, error: error instanceof Error ? error.message : String(error), code: error instanceof ActionError ? error.code : 'error' };
      }
      // W1: finishing or abandoning interrupts the open turns first; the reply waits for the room to close
      // (within the RPC limit — past it the close carries on and the page sees it on refresh).
      const closing = this.service.closingOf(room);
      if (closing) { await Promise.race([closing, sleep(CLOSE_REPLY_MS)]); seq = room.state.lastSeq; }
      // R102: only actions that would clear a draft report a stale version — finish/abandon
      // clear the whole draft, the others only when they own a form in FORM_FOR_ACTION.
      const actionClearsDraft = input.action === 'finish' || input.action === 'abandon' || Boolean(FORM_FOR_ACTION[input.action]);
      if (input.draftVersion !== undefined && input.draftVersion === draftVersion(input.roomId)) clearDraftForAction(input.roomId, input.action, line => this.service.log(line));
      else if (actionClearsDraft && input.draftVersion !== undefined) this.service.log(`草稿版本不符，未清 ${input.roomId}`);
      return { ok: true, seq, error: null, code: null };
    }, () => {
      const seq = room.state.requestIds[input.requestId];
      if (seq === undefined) return null;
      return { ok: true, seq, error: null, code: null };
    });
    if(result.ok&&!room.events.some(e=>e.event==='rpc_completed'&&e.request_id===input.requestId)){const saved={...result,seq:room.state.lastSeq+1};room.append({event:'rpc_completed',request_id:input.requestId,action:input.action,fingerprint,reply:saved});result=saved;}
    // Test switch R6: the reply arrives after the 30 s RPC limit, the action does not.
    await this.debugDelay();
    return result;
  }

  async reopen(input: RpcInput<typeof reopenRpc>) {
    const finger=requestFingerprint('reopen',{note:input.note},null),fingerprint=this.registerFingerprint(input.requestId,finger,input.roomId),prior=this.requestResult(input.roomId,input.requestId,finger);
    if(prior.status==='completed')return {...prior.reply,duplicate:true} as unknown as {ok:boolean;seq:number|null;error:string|null;code:string|null;duplicate:boolean};
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, seq: null, error: '房间不存在', code: 'not_found', duplicate: false };
    // 0.8 (R206): the close's archive tail still holds `closing` — a reopen that lands in that
    // short window waits it out instead of bouncing back with a transient 'closing' error.
    const closing = this.service.closingOf(room);
    if (closing) await Promise.race([closing, sleep(CLOSE_REPLY_MS)]);
    let result: { ok: boolean; seq: number | null; error: string | null; code: string | null; duplicate: boolean };
    try { result = await this.once(input.requestId, () => {
      try {
        const out = this.service.reopenRoom(room, input.note, input.requestId);
        return { ok: true, seq: out.seq, error: null, code: null } as const;
      } catch (error) {
        return { ok: false, seq: null, error: error instanceof Error ? error.message : String(error), code: error instanceof ActionError ? error.code : 'error' } as const;
      }
    }, () => {
      const event = room.events.find(e => e.event === 'room_reopened' && e.request_id === input.requestId);
      if (!event) return null;
      return { ok: true, seq: event.seq, error: null, code: null };
    }); } catch (error) {
      return { ok: false, seq: null, error: `自动取消归档失败：${error instanceof Error ? error.message : String(error)}`, code: 'archive', duplicate: false };
    }
    if (result.ok) {
      try { setArchived(room.id, false); }
      catch (error) { return { ok: false, seq: result.seq, error: `自动取消归档失败：${error instanceof Error ? error.message : String(error)}`, code: 'archive', duplicate: result.duplicate }; }
      this.service.kick();
    }
    if(result.ok&&!room.events.some(e=>e.event==='rpc_completed'&&e.request_id===input.requestId)){const saved={...result,seq:room.state.lastSeq+1};room.append({event:'rpc_completed',request_id:input.requestId,action:'reopen',fingerprint,reply:saved});result=saved;}
    await this.debugDelay();
    return result;
  }

  preview(input: RpcInput<typeof previewRpc>) {
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, error: '房间不存在', packages: [] };
    const sayOutcome = (participantId: string, outcome: SayOutcome) => {
      const who = participant(room.state, participantId);
      const label = who?.label ?? participantId;
      if (outcome.kind === 'package') return { participantId, label, kind: 'package', text: outcome.text, chars: outcome.context.chars, groups: outcome.groups, context: outcome.context };
      if (outcome.kind === 'needs_summary') return { participantId, label, kind: 'needs_summary', boundary: outcome.boundary, recentChars: outcome.recentChars };
      return { participantId, label, kind: 'over_budget', reason: outcome.reason, chars: outcome.chars, limit: outcome.limit };
    };
    try {
      if (input.kind === 'task') {
        const out = this.service.previewTask(room, { text: input.text, executor: input.executor, new_session: input.new_session, writer: input.writer, verifier: input.verifier, quote_seqs: input.quote_seqs });
        return {
          ok: true, error: null,
          packages: out.map(x => {
            if (x.kind === 'say') return sayOutcome(x.participantId, x.outcome);
            if (x.kind === 'execute') return { participantId: x.participantId, label: x.label, kind: 'task_package', text: x.text, chars: x.context.chars, context: x.context };
            return { kind: 'task_later', label: x.label, text: x.text };
          }) as Record<string, unknown>[],
        };
      }
      const out = this.service.preview(room, { to: input.to, text: input.text, mode: input.mode, fill: input.fill, consult: input.consult, quote_seqs: input.quote_seqs, mentions: input.mentions });
      return { ok: true, error: null, packages: out.map(x => sayOutcome(x.participantId, x.outcome)) as Record<string, unknown>[] };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), packages: [] };
    }
  }

  packages(input: RpcInput<typeof packageRpc>) {
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, error: '房间不存在', packages: [] };
    // A relay id lists that relay's packages (sheet, execution, verification, resubmits, rebuilds) instead of a batch's.
    const relay = room.state.relays.find(r => r.id === input.batchId);
    const batch = relay ? null : batchById(room.state, input.batchId);
    if (!batch && !relay) return { ok: false, error: '批次不存在', packages: [] };
    const seqs = relay ? relay.dispatches : batch!.dispatches;
    const packages = seqs.map(seq => room.state.dispatches[seq]).filter(d => d && (relay ? true : d.kind === 'say' || d.kind === 'rebuild')).map(d => ({
      participantId: d.participantId, label: participant(room.state, d.participantId)?.label ?? d.participantId, messageId: d.messageId, kind: d.kind, phase: d.phase, text: d.text, context: d.context,
    }));
    return { ok: true, error: null, packages };
  }

  archive(input: RpcInput<typeof archiveRpc>) {
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, archived: false, error: '房间不存在' };
    try { setArchived(input.roomId, input.archived); }
    catch (error) { return { ok: false, archived: readArchive()[input.roomId] !== undefined, error: error instanceof Error ? error.message : String(error) }; }
    return { ok: true, archived: input.archived, error: null };
  }

  exportRoom(input: RpcInput<typeof exportRpc>) {
    const room = this.service.store.get(input.roomId);
    if (!room) return { ok: false, recordDir: null, roomMd: null, error: '房间不存在' };
    if(room.readOnlyReason)return {ok:false,recordDir:room.recordDir,roomMd:null,error:`房间只读：${room.readOnlyReason}`};
    const file = path.join(room.recordDir, 'room.md');
    writeAtomic(file, renderRoomMarkdown(room.events));
    return { ok: true, recordDir: room.recordDir, roomMd: file, error: null };
  }

  draftGet(input: RpcInput<typeof draftGetRpc>) {
    try { return { ok: true, data: readDraft(input.name), version: draftVersion(input.name), error: null }; }
    catch (error) { return { ok: false, data: null, version: 0, error: error instanceof Error ? error.message : String(error) }; }
  }

  draftPut(input: RpcInput<typeof draftPutRpc>) {
    try {
      const r = putDraft(input.name, input.data, input.baseVersion, line => this.service.log(line));
      return r.ok ? { ok: true, conflict: false, version: r.version, data: null, error: null }
        : { ok: false, conflict: true, version: r.version, data: r.data, error: null };
    }
    catch (error) { return { ok: false, conflict: false, version: 0, data: null, error: error instanceof Error ? error.message : String(error) }; }
  }

  draftClear(input: RpcInput<typeof draftClearRpc>) {
    try {
      const r = clearDraftChecked(input.name, input.form ?? undefined, input.baseVersion, line => this.service.log(line));
      return r.ok ? { ok: true, conflict: false, version: r.version, data: null, error: null }
        : { ok: false, conflict: true, version: r.version, data: r.data, error: null };
    }
    catch (error) { return { ok: false, conflict: false, version: 0, data: null, error: error instanceof Error ? error.message : String(error) }; }
  }

  snapshotConsistency() {
    return [...this.service.store.rooms.values()].map(r => {
      let snapshotSeq: number | null = null;
      try { snapshotSeq = JSON.parse(fs.readFileSync(path.join(roomsDir(), `${r.id}.json`), 'utf8')).last_seq; } catch { snapshotSeq = null; }
      // O08: memory, snapshot and the last complete ledger record must all agree.
      const jsonlSeq = lastLedgerSeq(r.jsonlPath) ?? -1;
      return { roomId: r.id, jsonlSeq, snapshotSeq, ok: snapshotSeq === jsonlSeq && r.state.lastSeq === jsonlSeq };
    });
  }
}
