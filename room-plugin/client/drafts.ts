import {useCachePartition,partitionFor} from './cache-scope.tsx';
import type {CachePartition} from '../shared/core/client-cache.ts';
// R48/R49: in-memory drafts survive remount; disk drafts survive reload via RPC.
import { useEffect, useState } from 'react';
import {
  applyDraftAction, mergeNewRoomDraft, mergeRoomDraft, parseScreenDraft, pruneNewRoomDraft, pruneRoomDraft,
  type ComposerDraft, type FormDraft, type NewRoomDraft, type RoomDraft, type ScreenDraft,
} from '../shared/core/drafts.ts';
import { useDraftApi, type DraftApi } from './api.ts';

const DEBOUNCE_MS = 1000;

export interface RoomUiDraft {
  sheet: unknown | null;
  drawer: string | null;
  discussing: string | null;
}

interface RoomSlot extends PersistState {
  draft: RoomDraft;
  ui: RoomUiDraft;
}

interface PersistState {
  scope?:string;
  error?:string|null;
  hydrated: boolean;
  dirtyBeforeHydrate: boolean;
  persisted: string;
  /** R84: the draft version this window last confirmed. */
  baseVersion: number;
  /** R86: set when a save was refused because another window wrote first. */
  conflict: DraftConflict | null;
}

export interface DraftConflict {
  version: number;
  data: Record<string, unknown> | null;
}

const blank = { hydrated: false, dirtyBeforeHydrate: false, persisted: '', baseVersion: 0, conflict: null };
const scopeName=(partition:CachePartition,name:string)=>JSON.stringify([partition.hostId,partition.version,name]);
const stateName=(state:PersistState,name:string)=>JSON.stringify([state.scope,name]);
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const serials = new Map<string, number>();
const chains = new Map<string, Promise<void>>();
const writing = new Set<string>();
const watchers = new Map<string, Set<() => void>>();

function watch(name: string, cb: () => void): () => void {
  let set = watchers.get(name);
  if (!set) { set = new Set(); watchers.set(name, set); }
  set.add(cb);
  return () => { set.delete(cb); };
}

function notify(name: string): void {
  watchers.get(name)?.forEach(cb => cb());
}

function fingerprint(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, normalize(child)]));
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

function bumpSerial(name: string): number {
  const next = (serials.get(name) ?? 0) + 1;
  serials.set(name, next);
  const timer = timers.get(name);
  if (timer) clearTimeout(timer);
  timers.delete(name);
  return next;
}

function queuePut(api: DraftApi, name: string, data: Record<string, unknown>, state: PersistState, delay: number): Promise<void> | void {
  const runtime=stateName(state,name),mine = bumpSerial(runtime);
  const commit = () => {
    timers.delete(runtime);
    const previous = chains.get(runtime) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      if (serials.get(runtime) !== mine) return;
      writing.add(stateName(state,name));
      try {
        const r = await api.put(name, data, state.baseVersion);
        if (r.ok) {
          state.baseVersion = r.version;
          state.persisted = fingerprint(data);
          state.dirtyBeforeHydrate = false;state.error=null;notify(stateName(state,name));
          if (state.conflict) { state.conflict = null; notify(stateName(state,name)); }
        } else if (r.conflict && r.version !== state.baseVersion) {
          // R86: the write was refused because another window saved first. Surface it once;
          // a stale in-flight refusal reporting the version we already adopted is not a conflict.
          state.conflict = { version: r.version, data: r.data };
          notify(stateName(state,name));
        }
      } catch(error) {
        state.error=error instanceof Error?error.message:String(error);notify(stateName(state,name));
        // A later edit or remount retries from the last confirmed disk fingerprint.
        console.warn(`discussion-room draft write failed: ${name}; keeping the last confirmed fingerprint`);
      } finally {
        writing.delete(stateName(state,name));
      }
    });
    chains.set(runtime, task);
    return task;
  };
  if (delay > 0) timers.set(runtime, setTimeout(commit, delay));
  else return commit();
}

function persistData(api: DraftApi, name: string, data: Record<string, unknown>, state: PersistState, immediate = false): Promise<void> | void {
  if (!state.hydrated) {
    state.dirtyBeforeHydrate = true;
    return;
  }
  const unchanged = fingerprint(data) === state.persisted;
  if (unchanged && !writing.has(stateName(state,name))) {
    bumpSerial(stateName(state,name));
    state.dirtyBeforeHydrate = false;
    return;
  }
  return queuePut(api, name, data, state, immediate ? 0 : DEBOUNCE_MS);
}

function roomSlot(partition:CachePartition,roomId:string):RoomSlot {
  return partition.drafts[roomId]??=( {draft:{},ui:{sheet:null,drawer:null,discussing:null},...blank,scope:scopeName(partition,roomId)} );
}
export function rememberedScreen(hostId:string):ScreenDraft{return partitionFor(hostId).screen.value;}
async function readTwice(api:DraftApi,name:string){try{return await api.get(name);}catch{await new Promise(resolve=>setTimeout(resolve,500));return api.get(name);}}


/** R86: 「用我这份覆盖」 resends the local copy against the server's version; 「放弃我的改动」 loads theirs. */
export async function resolveConflict(
  api: DraftApi, name: string, state: PersistState, choice: 'overwrite' | 'discard',
  applyServer: (data: Record<string, unknown> | null) => void, localData: () => Record<string, unknown>,
): Promise<void> {
  const c = state.conflict;
  if (!c) return;
  bumpSerial(stateName(state,name)); // cancel any queued write of the now-decided copy
  if (choice === 'discard') {
    applyServer(c.data);
    state.persisted = fingerprint(c.data ?? {});
    state.baseVersion = c.version;
    state.conflict = null;
    notify(stateName(state,name));
    return;
  }
  // R97: send exactly the copy captured now; edits made while the request is in
  // flight must not be folded into the persisted fingerprint.
  const sent = localData();
  let saved = false;
   writing.add(stateName(state,name));
  try {
    const r = await api.put(name, sent, c.version);
    if (r.ok) {
      state.baseVersion = r.version;
      state.persisted = fingerprint(sent);
      state.conflict = null;
      saved = true;
    } else if (r.conflict && r.version !== state.baseVersion) {
      state.conflict = { version: r.version, data: r.data };
    }
  } finally {
    writing.delete(stateName(state,name));
  }
  if (saved && fingerprint(localData()) !== state.persisted) {
    // The host kept typing while the overwrite was in flight; save that newer copy now.
    void persistData(api, name, localData(), state, true);
  }
  notify(stateName(state,name));
}

export function useScreenDraft() {
 const api=useDraftApi(),partition=useCachePartition(),mem=partition.screen as {value:ScreenDraft;hasMemory:boolean;generation:number}&PersistState;
 mem.scope=scopeName(partition,'screen');const [,render]=useState(0),[retry,setRetry]=useState(0);
 useEffect(()=>watch(stateName(mem,'screen'),()=>render(n=>n+1)),[mem]);
 useEffect(()=>{let alive=true;const generation=mem.generation;
   void readTwice(api,'screen').then(res=>{if(!alive)return;const persisted=parseScreenDraft(res.data)??{kind:'list'};
     if(!mem.dirtyBeforeHydrate&&generation===mem.generation)mem.value=persisted;
     const conflict=mem.hydrated&&mem.dirtyBeforeHydrate&&mem.baseVersion!==res.version;
     if(conflict)mem.conflict={version:res.version,data:res.data};else{mem.persisted=fingerprint(persisted);mem.baseVersion=res.version;}
     mem.hydrated=true;mem.hasMemory=true;mem.error=null;render(n=>n+1);
     if(!conflict&&(mem.dirtyBeforeHydrate||fingerprint(mem.value)!==mem.persisted))void persistData(api,'screen',mem.value,mem,true);
   }).catch(error=>{if(!alive)return;mem.error=error instanceof Error?error.message:String(error);render(n=>n+1);});
   return()=>{alive=false;};
 },[api,mem,retry]);
 const setScreen=(next:ScreenDraft)=>{if(fingerprint(next)===fingerprint(mem.value)&&mem.hasMemory)return;mem.value=next;mem.hasMemory=true;mem.generation++;mem.dirtyBeforeHydrate=true;notify(stateName(mem,'screen'));void persistData(api,'screen',next,mem,true);};
 return {screen:mem.value,setScreen,ready:mem.hasMemory,error:mem.error,retry:()=>setRetry(n=>n+1),conflict:mem.conflict,resolve:(choice:'overwrite'|'discard')=>resolveConflict(api,'screen',mem,choice,data=>{mem.value=parseScreenDraft(data)??{kind:'list'};mem.generation++;},()=>mem.value)};
}

export function useNewRoomDraft() {
  const api = useDraftApi(),partition=useCachePartition(),newRoomMem=partition.newRoom as {value:NewRoomDraft}&PersistState;newRoomMem.scope=scopeName(partition,'new-room');
  const [, setRev] = useState(0);
  const [ready, setReady] = useState(newRoomMem.hydrated);

  useEffect(() => watch(stateName(newRoomMem,'new-room'), () => setRev(n => n + 1)), [newRoomMem]);

  useEffect(() => {
    if(newRoomMem.hydrated){setReady(true);void persistData(api,'new-room',pruneNewRoomDraft(newRoomMem.value) as Record<string,unknown>,newRoomMem,true);return;}
    let alive = true;
    void readTwice(api,'new-room').then(res => {
      if (!alive) return;
      const persisted = res.data && typeof res.data === 'object' ? pruneNewRoomDraft(res.data as NewRoomDraft) : {};
      newRoomMem.value = mergeNewRoomDraft(persisted, newRoomMem.value);
      newRoomMem.persisted = fingerprint(persisted);
      newRoomMem.baseVersion = res.version;
      newRoomMem.hydrated = true;
      setRev(n => n + 1);
      setReady(true);
      if (newRoomMem.dirtyBeforeHydrate) void persistData(api, 'new-room', pruneNewRoomDraft(newRoomMem.value) as Record<string, unknown>, newRoomMem);
    }).catch(error=>{if(!alive)return;const state=newRoomMem;state.error=error instanceof Error?error.message:String(error);setRev(n=>n+1);});
    return () => { alive = false; };
  }, [api]);

  const set = <K extends keyof NewRoomDraft>(key: K, value: NewRoomDraft[K]) => {
    const next = { ...newRoomMem.value, [key]: value };
    if (fingerprint(next) === fingerprint(newRoomMem.value)) return;
    newRoomMem.value = next;
    setRev(n => n + 1);
    void persistData(api, 'new-room', pruneNewRoomDraft(newRoomMem.value) as Record<string, unknown>, newRoomMem);
  };

  const flush = async () => {
    await persistData(api, 'new-room', pruneNewRoomDraft(newRoomMem.value) as Record<string, unknown>, newRoomMem, true);
    // R94: an unresolved conflict must stop the submit that asked for this flush.
    if (newRoomMem.conflict) throw new Error('草稿和另一个窗口冲突，先选覆盖或放弃');
  };

  const clear = () => {
    newRoomMem.value = {};
    setRev(n => n + 1);
    void persistData(api, 'new-room', {}, newRoomMem, true);
  };

  const resolve = (choice: 'overwrite' | 'discard') => resolveConflict(
    api, 'new-room', newRoomMem, choice,
    data => { newRoomMem.value = pruneNewRoomDraft((data ?? {}) as NewRoomDraft); },
    () => pruneNewRoomDraft(newRoomMem.value) as Record<string, unknown>,
  );

  // R102: a function, not a snapshot — the submit must send the version on disk NOW, not the
  // one from when the page rendered (a debounced save may have advanced it since).
  const draftVersion = () => newRoomMem.baseVersion;

  return { error:newRoomMem.error,ready, value: newRoomMem.value, set, clear, flush, conflict: newRoomMem.conflict, resolve, draftVersion };
}

export function useRoomDraft(roomId: string) {
  const api = useDraftApi(),partition=useCachePartition();
  const slot = roomSlot(partition,roomId);
  const [, setRev] = useState(0);
  const [ready, setReady] = useState(slot.hydrated);

  useEffect(() => watch(stateName(slot,roomId), () => setRev(n => n + 1)), [slot,roomId]);

  useEffect(() => {
    const current = roomSlot(partition,roomId);
    if(current.hydrated){setReady(true);void persistData(api,roomId,pruneRoomDraft(current.draft) as Record<string,unknown>,current,true);return;}
    let alive = true;
    void readTwice(api,roomId).then(res => {
      if (!alive) return;
      const latest = roomSlot(partition,roomId);
      if (!latest.hydrated) {
        latest.baseVersion = res.version;
        const persisted = res.data ? pruneRoomDraft(res.data as RoomDraft) : {};
        const current = latest.draft;
        const merged = mergeRoomDraft(persisted, current);
        // Empty text is removed from the disk draft, but it remains meaningful while a sheet
        // is open: it prevents that sheet from falling back to the room's current value.
        latest.draft = current.forms ? { ...merged, forms: { ...merged.forms, ...current.forms } } : merged;
        latest.persisted = fingerprint(persisted);
      }
      latest.hydrated = true;
      setRev(n => n + 1);
      setReady(true);
      if (latest.dirtyBeforeHydrate) void persistData(api, roomId, pruneRoomDraft(latest.draft) as Record<string, unknown>, latest);
    }).catch(error=>{if(!alive)return;const state=roomSlot(partition,roomId);state.error=error instanceof Error?error.message:String(error);setRev(n=>n+1);});
    return () => { alive = false; };
  }, [api, roomId]);

  const persist = (immediate = false) => {
    const data = pruneRoomDraft(slot.draft) as Record<string, unknown>;
    return persistDraft(data, immediate);
  };

  const persistDraft = (data: Record<string, unknown>, immediate = false) => persistData(api, roomId, data, slot, immediate);

  const setComposer = (partial: Partial<ComposerDraft>) => {
    const prev = slot.draft.composer ?? {};
    const next = { ...slot.draft, composer: { ...prev, ...partial } };
    if (fingerprint(next) === fingerprint(slot.draft)) return;
    slot.draft = next;
    setRev(n => n + 1);
    persist();
  };

  const setForm = (name: string, value: FormDraft | null) => {
    const forms = { ...slot.draft.forms };
    if (!value) delete forms[name];
    else forms[name] = value;
    const next: RoomDraft = { ...slot.draft };
    if (Object.keys(forms).length) next.forms = forms;
    else delete next.forms;
    if (fingerprint(next) === fingerprint(slot.draft)) return;
    slot.draft = next;
    setRev(n => n + 1);
    persist();
  };

  const setUi = (partial: Partial<RoomUiDraft>) => {
    slot.ui = { ...slot.ui, ...partial };
    setRev(n => n + 1);
  };

  const afterAction = (action: string, payload: Record<string, unknown> = {}) => {
    slot.draft = applyDraftAction(slot.draft, action, payload);
    if (action === 'finish' || action === 'abandon') {
      slot.ui = { sheet: null, drawer: null, discussing: null };
    }
    setRev(n => n + 1);
    persist(true);
  };

  const resolve = (choice: 'overwrite' | 'discard') => resolveConflict(
    api, roomId, slot, choice,
    data => { slot.draft = pruneRoomDraft((data ?? {}) as RoomDraft); },
    () => pruneRoomDraft(slot.draft) as Record<string, unknown>,
  );

  return {
    error:slot.error,ready,
    draft: slot.draft,
    ui: slot.ui,
    composer: slot.draft.composer ?? {},
    setComposer,
    setForm,
    setUi,
    afterAction,
    conflict: slot.conflict,
    resolve,
    // R102: read at call time — the in-memory slot tracks every confirmed save.
    draftVersion: () => roomSlot(partition,roomId).baseVersion,
  };
}
