// Files: <record dir>/room.jsonl (the facts), <record dir>/room.md (generated),
// ~/.paseo/discussion-room/rooms/<roomId>.json (snapshot with last_seq, and where the
// record lives), ~/.paseo/discussion-room/locks/<sha256>.json (project locks).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodeLines, finalizeEvent, EVENT_NAMES, SCHEMA_VERSION, type EventDraft, type RoomEvent } from '../shared/core/record.ts';
import { acquireWriter, ownsWriter } from './writer-lock.ts';
import { renderRoomMarkdown } from '../shared/core/render.ts';
import { foldEvents, reduce, type RoomState } from '../shared/core/state.ts';
import { canonicalProjectKeyInput } from '../shared/core/flow.ts';
import { dataHome } from './config.ts';
import { recordLedger } from './heartbeat-metrics.ts';

export interface Snapshot { last_seq: number; room_id: string; record_dir: string; short_name: string; template: string; updated_at: string }

/** WP4a: the store's host log; tests may omit it and derived-write failures stay silent. */
export interface RoomHooks { warn?: (line: string) => void; timing?: DerivedTiming }

/** WP4a: room.md's merged write can take a test clock and test timers. */
export interface DerivedTiming {
  now?: () => number;
  setTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (handle: ReturnType<typeof setTimeout>) => void;
}

const MARKDOWN_DELAY_MS = 5_000;
const MARKDOWN_MAX_WAIT_MS = 30_000;

export function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function writeAtomic(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (error) {
    // R02: a failed rename/write must not leave the whole rendered file behind as a *.tmp.
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

export function roomsDir(): string { return path.join(dataHome(), 'rooms'); }
function recordIndexFile(): string { return path.join(dataHome(), 'record-directories.json'); }
function recordIndex(): Record<string, string> {
  if (!fs.existsSync(recordIndexFile())) return {};
  const raw = JSON.parse(fs.readFileSync(recordIndexFile(), 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.values(raw).some(p => typeof p !== 'string' || !path.isAbsolute(p))) throw Error('记录目录索引损坏');
  return raw;
}
export function archiveFile(): string { return path.join(dataHome(), 'archive.json'); }

/** Set when archive.json exists but cannot be read (§5): the rooms are shown as not archived. */
export let archiveError: string | null = null;

/** R13: `{ roomId: ISO }`. Archiving hides a room from the default list and touches nothing else. */
export function readArchive(): Record<string, string> {
  if (!fs.existsSync(archiveFile())) { archiveError = null; return {}; }
  try {
    const raw = JSON.parse(fs.readFileSync(archiveFile(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.values(raw).some(at => typeof at !== 'string')) throw Error('归档索引格式损坏');
    const out = raw as Record<string, string>;
    archiveError = null;
    return out;
  } catch (error) {
    archiveError = error instanceof Error ? error.message : String(error);
    return {};
  }
}

export function setArchived(roomId: string, archived: boolean): Record<string, string> {
  const all = readArchive();
  if (archiveError) throw Error(`归档记录无法读取，请先修复 ${archiveFile()} 后重试：${archiveError}`);
  if (archived) all[roomId] = new Date().toISOString(); else delete all[roomId];
  writeAtomic(archiveFile(), JSON.stringify(all, null, 2));
  return all;
}

export function prefsFile(): string { return path.join(dataHome(), 'prefs.json'); }

export interface Prefs { finishSessions?: 'archive' | 'keep' }

/** 0.8 (R206): remembered host choices. An unreadable prefs.json is treated as empty. */
export function readPrefs(): Prefs {
  try {
    const raw = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) as Record<string, unknown>;
    return { finishSessions: raw.finishSessions === 'keep' ? 'keep' : raw.finishSessions === 'archive' ? 'archive' : undefined };
  } catch { return {}; }
}

export function writePrefs(patch: Prefs): void {
  const next = { ...readPrefs(), ...patch };
  writeAtomic(prefsFile(), JSON.stringify(next, null, 2));
}
export function locksDir(): string { return path.join(dataHome(), 'locks'); }

export class Room {
  events: RoomEvent[];
  state: RoomState;
  readonly recordDir: string;
  readOnlyReason: string | null = null;
  private readonly writer: ReturnType<typeof acquireWriter>;
  private readonly onChange: (room: Room, event: RoomEvent) => void;
  private readonly warn?: (line: string) => void;
  private readonly derivedWarnings = new Map<string, {key:string;part:string;reason:string;at:string}>();
  private readonly timing: Required<DerivedTiming>;
  private markdownDirty = false;
  private markdownDirtyAt = 0;
  private markdownTimer: ReturnType<typeof setTimeout> | null = null;
  private markdownWriteFailed = false;

  constructor(recordDir: string, events: RoomEvent[], onChange: (room: Room, event: RoomEvent) => void, writer?: ReturnType<typeof acquireWriter>, hooks?: RoomHooks) {
    this.recordDir = recordDir;
    this.events = events;
    this.state = foldEvents(events);
    this.onChange = onChange;
    this.warn = hooks?.warn;
    this.timing = {
      now: hooks?.timing?.now ?? (() => Date.now()),
      setTimeout: hooks?.timing?.setTimeout ?? ((callback, delayMs) => setTimeout(callback, delayMs)),
      clearTimeout: hooks?.timing?.clearTimeout ?? (handle => clearTimeout(handle)),
    };
    this.writer = writer ?? acquireWriter(recordDir,this.state.lastSeq);
    this.readOnlyReason = this.writer.reason;
    const unknown = events.find(e => !EVENT_NAMES.includes(e.event) || e.schema_version > SCHEMA_VERSION || ('event_version' in e && e.event_version !== 1));
    const unsupportedUpgrade=events.find(e=>e.event==='controller_protocol_upgraded'&&!(e.to==='controller-2'&&(e.from==='controller-1'&&e.min_writer_version==='0.12.0'||e.from==='controller-2'&&e.min_writer_version==='0.16.0'&&e.features.length===1&&e.features[0]==='questions')));
    if(unsupportedUpgrade)this.readOnlyReason='不支持协议升级或最低写者版本，房间只读';
    const protocol = events[0]?.event === 'room_created' ? events[0].protocol : undefined;
    if (unknown) this.readOnlyReason = `未知事件或未来版本（seq ${unknown.seq}），房间只读`;
    if (protocol && !['room-1','controller-1','controller-2'].includes(protocol)) this.readOnlyReason = `不支持记录协议 ${protocol}，房间只读`;
    if (!this.readOnlyReason && this.writer.writer) this.writer.writer.seq = Math.max(this.writer.writer.seq,this.state.lastSeq);
  }

  assertWritable(): void {
    if (!this.readOnlyReason && !ownsWriter(this.writer.writer)) this.readOnlyReason = '房间写锁已丢失，请重新加载';
    if (!this.readOnlyReason && this.writer.writer?.seq !== this.state.lastSeq) this.readOnlyReason = '房间已被同进程的另一实例推进，请重新加载';
    if (this.readOnlyReason) throw Error(`房间只读：${this.readOnlyReason}`);
  }
  close(): void {
    // O13: a plugin stop must not lose the last few seconds of room.md.
    this.flushDerived();
    this.writer.close();
  }
  private failedWrite(error: unknown): never {
    // B05: keep the reason free of the prefix `assertWritable` and the RPCs add, and name the next step here.
    this.readOnlyReason = `账本或派生文件写失败（${error instanceof Error ? error.message : String(error)}）。关掉占用记录文件的程序或腾出磁盘空间后，重载插件：paseo plugin reload discussion-room`;
    throw Error(`房间只读：${this.readOnlyReason}`,{cause:error});
  }

  get id(): string { return this.state.roomId; }
  get jsonlPath(): string { return path.join(this.recordDir, 'room.jsonl'); }

  /** Appends one line, flushes it to disk, then advances the state. */
  append(draft: EventDraft): RoomEvent {
    this.assertWritable();
    if(this.state.controller&&this.state.protocol==='controller-1'&&(
      ['question_asked','execution_plan_registered','execution_stage_entered','line_created','round_planned','round_resumed','round_dispatch_unknown','notice_sending','notice_unprepared'].includes(draft.event)
      ||draft.event==='notice_prepared'&&!!draft.member_ids||draft.event==='dispatch_pending'&&!!draft.batch_id
    ))this.append({event:'controller_protocol_upgraded',from:'controller-1',to:'controller-2',features:['stages','cards','batched-notices','attention'],min_writer_version:'0.12.0'});
    // 0.16.0: older writers reject this feature marker before attempting to append to question records.
    if(draft.event==='question_asked'&&!this.events.some(e=>e.event==='controller_protocol_upgraded'&&e.min_writer_version==='0.16.0'))this.append({event:'controller_protocol_upgraded',from:'controller-2',to:'controller-2',features:['questions'],min_writer_version:'0.16.0',event_version:1});
    const now = new Date();
    const last = Date.parse(this.state.lastTs);
    const ts = new Date(Math.max(now.getTime(), last)).toISOString();
    const event = finalizeEvent(draft, this.state.roomId, this.state.lastSeq + 1, ts);
    const line = JSON.stringify(event) + '\n';
    // O08: the heartbeat reports the slowest ledger write of the period; this is the file write only.
    const writeStarted = performance.now();
    try { const fd = fs.openSync(this.jsonlPath, 'a');
      try { const bytes=Buffer.from(line);let offset=0;while(offset<bytes.length){const written=fs.writeSync(fd,bytes,offset,bytes.length-offset);if(!written)throw Error('账本写入未前进');offset+=written;} fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } catch(error) { this.failedWrite(error); } finally { recordLedger(performance.now() - writeStarted); }
    this.events.push(event);
    try { this.state = reduce(this.state, JSON.parse(line) as RoomEvent); } catch(error) {this.failedWrite(error);}
    this.writer.writer!.seq = this.state.lastSeq;
    if (event.event !== 'round_activity') {
      // O13: the small snapshot stays synchronous; room.md is merged, so a burst of appends renders once.
      this.writeSnapshot();
      this.markDerivedDirty();
      if (event.event === 'room_closed') this.flushDerived();
    }
    try {this.onChange(this, event);}catch(error){this.failedWrite(error);}
    return event;
  }

  persistDerived(): void {
    if (this.readOnlyReason) return;
    this.assertWritable();
    // O13: snapshot and room.md are derived; a write failure here must not turn an fsync-ed fact into a read-only room.
    this.writeSnapshot();
    // O13: loadAll and create want both files now; only later appends merge their room.md writes.
    this.markdownDirty = true;
    this.markdownDirtyAt = this.timing.now();
    this.flushDerived();
  }

  getDerivedWarnings(): {part:string;reason:string;at:string}[] { return [...this.derivedWarnings.values()].map(({part,reason,at})=>({part,reason,at})); }
  // 0.15.6: read-only and closed rooms can repair derived files, but stale writers must never overwrite them.
  retryDerived(): {ok:boolean;error:string|null} {
    if(!ownsWriter(this.writer.writer)||this.writer.writer?.seq!==this.state.lastSeq)return {ok:false,error:'房间写锁已丢失或账本已推进，请重新加载后重试派生文件'};
    try{
      const ledger=readJsonl(this.jsonlPath);
      if(ledger.errors.length||JSON.stringify(ledger.events)!==JSON.stringify(this.events))return {ok:false,error:'账本与当前视图不一致，请重新加载后重试派生文件'};
    }catch(error){return {ok:false,error:'账本读取失败：'+String(error)};}
    this.writeSnapshot();
    this.markdownDirty=true;
    this.flushDerived(true);
    const warnings=this.getDerivedWarnings();
    return {ok:!warnings.length,error:warnings.length?warnings.map(w=>`${w.part}：${w.reason}`).join('；'):null};
  }

  /** O01: index only. The JSONL is the truth; copying the whole state here made every append rewrite it. */
  private writeSnapshot(): void {
    const snapshot: Snapshot = { last_seq: this.state.lastSeq, room_id: this.state.roomId, record_dir: this.recordDir, short_name: this.state.shortName, template: this.state.template, updated_at: this.state.lastTs };
    this.writeDerived('快照', path.join(roomsDir(), `${this.state.roomId}.json`), () => JSON.stringify(snapshot));
  }

  /** O13: write about five seconds after the last change, but never later than 30 seconds after the first dirty mark. */
  private markDerivedDirty(): void {
    const now = this.timing.now();
    // R02: after a failed write, the next change starts a fresh five-second window instead of an immediate rewrite.
    if (this.markdownWriteFailed) { this.markdownDirtyAt = now; this.markdownWriteFailed = false; }
    if (!this.markdownDirty) { this.markdownDirty = true; this.markdownDirtyAt = now; }
    if (this.markdownTimer) { this.timing.clearTimeout(this.markdownTimer); this.markdownTimer = null; }
    const delayMs = Math.max(0, Math.min(MARKDOWN_DELAY_MS, MARKDOWN_MAX_WAIT_MS - (now - this.markdownDirtyAt)));
    const timer = this.timing.setTimeout(() => { this.markdownTimer = null; this.flushDerived(); }, delayMs);
    timer.unref?.();
    this.markdownTimer = timer;
  }

  /** O13: writes room.md now when it is dirty — closing paths and tests use this instead of waiting. */
  flushDerived(allowReadOnly=false): void {
    if (this.markdownTimer) { this.timing.clearTimeout(this.markdownTimer); this.markdownTimer = null; }
    if (!this.markdownDirty) return;
    if (this.readOnlyReason&&!allowReadOnly) { this.markdownDirty = false; this.markdownDirtyAt = 0; this.markdownWriteFailed = false; return; }
    // R10: a stale Room instance must not overwrite room.md from events it no longer owns.
    if (!ownsWriter(this.writer.writer) || this.writer.writer?.seq !== this.state.lastSeq) return;
    if (this.writeDerived('room.md', path.join(this.recordDir, 'room.md'), () => renderRoomMarkdown(this.events))) {
      this.markdownDirty = false;
      this.markdownDirtyAt = 0;
      this.markdownWriteFailed = false;
    } else {
      this.markdownDirtyAt = this.timing.now();
      this.markdownWriteFailed = true;
    }
  }

  /** O13: one warning per room, file and reason; a successful write of that file arms it again. */
  private writeDerived(part: string, file: string, data: () => string | Buffer): boolean {
    try { writeAtomic(file, data()); this.derivedWarnings.delete(part); return true; }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // The temp name changes every attempt, so the dedupe key is the errno/syscall, not the text.
      const code = (error as NodeJS.ErrnoException).code;
      const key = code ? `${code}:${(error as NodeJS.ErrnoException).syscall ?? ''}` : reason;
      const previous=this.derivedWarnings.get(part);
      this.derivedWarnings.set(part,{key,part,reason,at:new Date(this.timing.now()).toISOString()});
      if (previous?.key !== key) {
        this.warn?.(`room ${this.id}: ${part} 写失败（${reason}）；房间照常可写，下次写派生文件时重试`);
      }
      return false;
    }
  }

  writeRecordFile(name: string, content: string): { path: string; sha256: string } {
    this.assertWritable();
    const file = path.join(this.recordDir, name);
    try { writeAtomic(file, content); } catch(error) { this.failedWrite(error); }
    return { path: file, sha256: sha256(content) };
  }
}

export function readJsonl(file: string): { events: RoomEvent[]; errors: string[] } {
  const result = decodeLines(fs.readFileSync(file, 'utf8'));
  if (!result.errors.length) for (let i = 0; i < result.events.length; i++) if (result.events[i].seq !== i + 1) { result.errors.push(`seq 不连续：期望 ${i + 1}，实际 ${result.events[i].seq}`); break; }
  return result;
}

export class RoomStore {
  readonly rooms = new Map<string, Room>();
  readonly loadErrors: { roomId: string; error: string }[] = [];
  private readonly onChange: (room: Room, event: RoomEvent) => void;
  private readonly hooks?: RoomHooks;

  constructor(onChange: (room: Room, event: RoomEvent) => void, hooks?: RoomHooks) { this.onChange = onChange; this.hooks = hooks; }

  derivedWarnings() { return [...this.rooms.values()].flatMap(room=>room.getDerivedWarnings().map(w=>({roomId:room.id,...w}))); }

  /** Start-up: JSONL is the truth; a snapshot that disagrees is rewritten. */
  loadAll(log: (line: string) => void): void {
    fs.mkdirSync(roomsDir(), { recursive: true });
    let directories: Record<string, string>;
    try { directories = recordIndex(); } catch (error) { this.loadErrors.push({roomId:'index',error:String(error)}); directories = {}; }
    for (const file of fs.readdirSync(roomsDir())) {
      if (!file.endsWith('.json')) continue;
      const roomId = file.slice(0, -5);
      try { const snapshot = JSON.parse(fs.readFileSync(path.join(roomsDir(), file), 'utf8')) as Snapshot; directories[roomId] = snapshot.record_dir; }
      catch (error) { if (!directories[roomId]) this.loadErrors.push({roomId,error:String(error)}); }
    }
    for (const [roomId, directory] of Object.entries(directories)) {
      if (this.rooms.has(roomId)) continue;
      let writer: ReturnType<typeof acquireWriter> | undefined;
      try {
        const jsonl = path.join(directory, 'room.jsonl');
        if (!fs.existsSync(jsonl)) { this.loadErrors.push({ roomId, error: `记录文件不存在：${jsonl}` }); continue; }
        writer=acquireWriter(directory,0);
        const raw = fs.readFileSync(jsonl, 'utf8'), end = raw.trimEnd(), last = end.lastIndexOf('\n') + 1;
        if (!writer.reason && last > 0) try { JSON.parse(end.slice(last)); } catch {
          const prefix = raw.slice(0, last), parsed = decodeLines(prefix);
          if (!parsed.errors.length) {
            writeAtomic(jsonl + `.incomplete-${Date.now()}.bak`, raw);
            writeAtomic(jsonl, prefix);
            const warning = '记录末行残缺，已忽略；原文件保存在同目录备份';
            this.loadErrors.push({roomId,error:warning}); log(`room ${roomId}: ${warning}`);
          }
        }
        const { events, errors } = readJsonl(jsonl);
        if (errors.length) { this.loadErrors.push({ roomId, error: `记录有无法解析的行：${errors.slice(0, 3).join('；')}` }); continue; }
        const room = new Room(directory, events, this.onChange,writer,this.hooks);
        if (room.id !== roomId) throw Error('记录里的房间编号与目录索引不一致');
        this.rooms.set(roomId, room);
        writer=undefined;
        room.persistDerived();
        if (room.readOnlyReason) {this.loadErrors.push({roomId,error:room.readOnlyReason});log(`room ${roomId}: ${room.readOnlyReason}`);}
      } catch (error) {
        this.loadErrors.push({ roomId, error: error instanceof Error ? error.message : String(error) });
      } finally { writer?.close(); }
    }
    writeAtomic(recordIndexFile(), JSON.stringify(directories));
  }

  create(recordDir: string, created: RoomEvent): Room {
    fs.mkdirSync(recordDir, { recursive: true });
    const jsonl = path.join(recordDir, 'room.jsonl');
    if (fs.existsSync(jsonl)) throw new Error(`记录目录里已经有 room.jsonl：${recordDir}`);
    const writer=acquireWriter(recordDir,0);
    if (writer.reason) throw Error(`房间只读：${writer.reason}`);
    try {
    // Probe writability before committing to the directory.
    const probe = path.join(recordDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
    const line = JSON.stringify(created) + '\n';
    const fd = fs.openSync(jsonl, 'wx');
    try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const room = new Room(recordDir, [JSON.parse(line) as RoomEvent], this.onChange,writer,this.hooks);
    const directories = recordIndex(); directories[room.id] = recordDir;
    writeAtomic(recordIndexFile(), JSON.stringify(directories));
    this.rooms.set(room.id, room);
    room.persistDerived();
    return room;
    } catch(error) {writer.close();throw error;}
  }

  get(roomId: string): Room | null { return this.rooms.get(roomId) ?? null; }
  close(): void {for(const room of this.rooms.values())room.close();}
}

// ---------------- project locks (R17) ----------------

export function projectKey(projectDir: string): string {
  return sha256(canonicalProjectKeyInput(path.resolve(projectDir))).slice(0, 32);
}

export interface LockFile { room_id: string; short_name: string; project_dir: string; acquired_at: string }

export function readLock(key: string): LockFile | null {
  try { return JSON.parse(fs.readFileSync(path.join(locksDir(), `${key}.json`), 'utf8')) as LockFile; } catch { return null; }
}

/** Takes the lock if it is free or stale; `isLive(roomId)` says whether a holder still counts. */
export function tryLock(key: string, room: { id: string; shortName: string; projectDir: string }, isLive: (roomId: string) => boolean): { acquired: true } | { acquired: false; holder: LockFile } {
  fs.mkdirSync(locksDir(), { recursive: true });
  const file = path.join(locksDir(), `${key}.json`);
  const holder = readLock(key);
  if (holder && holder.room_id !== room.id && isLive(holder.room_id)) return { acquired: false, holder };
  writeAtomic(file, JSON.stringify({ room_id: room.id, short_name: room.shortName, project_dir: room.projectDir, acquired_at: new Date().toISOString() } satisfies LockFile, null, 2));
  const after = readLock(key);
  return after?.room_id === room.id ? { acquired: true } : { acquired: false, holder: after! };
}

export function releaseLock(key: string, roomId: string): boolean {
  const holder = readLock(key);
  if (holder?.room_id !== roomId) return false;
  fs.rmSync(path.join(locksDir(), `${key}.json`), { force: true });
  return true;
}

/**
 * 0.7.1-r1 (R144): several unsafe records can point at one project — a buggy close could free the
 * lock file under another room whose record still claims it. When a releasing room sees such a
 * claim, the file is handed to that room instead of being removed, so the project stays owned
 * until every recorded holder's turns are confirmed ended.
 */
export function handoffLock(key: string, room: { id: string; shortName: string; projectDir: string }): void {
  fs.mkdirSync(locksDir(), { recursive: true });
  writeAtomic(path.join(locksDir(), `${key}.json`), JSON.stringify({ room_id: room.id, short_name: room.shortName, project_dir: room.projectDir, acquired_at: new Date().toISOString() } satisfies LockFile, null, 2));
}
