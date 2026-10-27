// Host drafts (R48/R49). Pure helpers shared by the worker and the client.
// The record never sees these objects; only `{data}/drafts/*.json` does.

export const DRAFT_FORM_FOR_ACTION: Record<string, string> = {
  say: 'composer',
  start: 'composer',
  cc: 'composer',
  // Legacy 0.4.0 drafts used one `raise` form. Guard-aware client cleanup below
  // keeps this entry so an old draft is still cleared by the worker.
  raise_limit: 'raise',
  focus: 'focus',
  summary_correct: 'summary',
  summary_write: 'summary_write',
  // 0.7: the dispatch text lives in the composer; a successful task_start clears it.
  task_start: 'composer',
};

export function draftFormForAction(action: string, payload: Record<string, unknown> = {}): string | undefined {
  if (action === 'raise_limit') {
    if (payload.guard === 'ask_limit') return 'raise_ask_limit';
    if (payload.guard === 'token_budget') return 'raise_token_budget';
    if (payload.guard === 'context_swap_tokens') return 'raise_context_swap_tokens';
  }
  return DRAFT_FORM_FOR_ACTION[action];
}

export type ScreenDraft = { kind: 'list' } | { kind: 'new' } | { kind: 'room'; roomId: string };

/** R123: the implementation-mode settings ride along in the composer draft.
 *  R213: executor also carries the model/thinking pick from the config sheet. */
export interface ImplDraft {
  on?: boolean;
  executor?: { provider: string; mode: string | null; model?: string | null; thinking?: string | null } | null;
  newSession?: boolean;
  /** 0.10 (R408): 新开会话 (the default) or 由讨论参与者验收 — `verifier` is that participant. */
  verifierSession?: 'fresh' | 'participant';
  verifier?: string | null;
  writerOn?: boolean;
  writer?: string | null;
}

export interface ComposerDraft {
  text?: string;
  /** Before the first message: the recipients picked locally (empty = everyone). 0.9 reads the target from the room after that. */
  to?: string[];
  mode?: 'auto' | 'quote' | 'none';
  quotes?: number[];
  impl?: ImplDraft;
  /** 0.9 (R252): 「问问 X」 — this one message goes to X; the next goes back to the current target. */
  consult?: string;
  /** 0.9 (R252): the 补齐条 choice for this message — 补齐背景 or 只问这一句. */
  fill?: 'fill' | 'blind';
}

export type FormDraft = Record<string, unknown>;

export interface RoomDraft {
  composer?: ComposerDraft;
  forms?: Record<string, FormDraft>;
}

/** R211: one participant/recorder row carries its session config into the draft. */
export interface ProwDraft { provider: string; mode: string | null; model?: string | null; thinking?: string | null }

export interface NewRoomDraft {
  projectDir?: string;
  typingProject?: boolean;
  shortName?: string;
  /** 0.7 shape: capability keys 'provider:mode'. R211 reads it only to migrate into `prows`. */
  picked?: string[];
  /** R211: one row per participant with its model/thinking pick. */
  prows?: ProwDraft[];
  toAll?: boolean;
  to?: string[];
  text?: string;
  advanced?: boolean;
  /** 0.7 shape; R211 reads it only to migrate into `recorderCfg`. */
  recorderKey?: string | null;
  recorderCfg?: ProwDraft | null;
  defaultMode?: 'auto' | 'none';
  askLimit?: string;
  reworkLimit?: string;
  tokenBudget?: string;
  contextSwapTokens?: string;
  recordDir?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseScreenDraft(data: unknown): ScreenDraft | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const kind = (data as { kind?: unknown }).kind;
  if (kind === 'list') return { kind: 'list' };
  if (kind === 'new') return { kind: 'new' };
  if (kind === 'room' && typeof (data as { roomId?: unknown }).roomId === 'string' && UUID.test((data as { roomId: string }).roomId)) {
    return { kind: 'room', roomId: (data as { roomId: string }).roomId };
  }
  return null;
}

function filledText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function formWorthKeeping(form: FormDraft): boolean {
  for (const [key, value] of Object.entries(form)) {
    if (key === 'note' || key === 'text') {
      if (filledText(value)) return true;
      continue;
    }
    if (value === undefined || value === null || value === '' || value === false) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    return true;
  }
  return false;
}

/** Keep meaningful implementation settings only; a bare `{}` impl is dropped. */
function pruneImpl(impl: ImplDraft): ImplDraft | null {
  const out: ImplDraft = {};
  if (impl.on) out.on = true;
  if (impl.executor && typeof impl.executor.provider === 'string' && impl.executor.provider) out.executor = { provider: impl.executor.provider, mode: impl.executor.mode ?? null, model: impl.executor.model ?? null, thinking: impl.executor.thinking ?? null };
  if (impl.newSession) out.newSession = true;
  if (impl.verifierSession === 'fresh' || impl.verifierSession === 'participant') out.verifierSession = impl.verifierSession;
  if (impl.verifier) out.verifier = impl.verifier;
  if (impl.writerOn) {
    out.writerOn = true;
    if (impl.writer) out.writer = impl.writer;
  }
  return Object.keys(out).length ? out : null;
}

/** Keep room selections even without text; empty message content is not a preference. */
export function pruneRoomDraft(draft: RoomDraft): RoomDraft {
  const out: RoomDraft = {};
  const c = draft.composer;
  if (c) {
    const impl = c.impl ? pruneImpl(c.impl) : null;
    const text = filledText(c.text);
    const to = (c.to ?? []).length > 0;
    const quotes = (c.quotes ?? []).length > 0;
    if (text || to || quotes || impl || c.mode || c.consult || c.fill) {
      const composer: ComposerDraft = {};
      if (typeof c.text === 'string') composer.text = c.text;
      if (c.to?.length) composer.to = c.to;
      if (c.mode) composer.mode = c.mode;
      if (c.quotes?.length) composer.quotes = c.quotes;
      if (impl) composer.impl = impl;
      if (typeof c.consult === 'string' && c.consult) composer.consult = c.consult;
      if (c.fill === 'fill' || c.fill === 'blind') composer.fill = c.fill;
      out.composer = composer;
    }
  }
  if (draft.forms) {
    const forms: Record<string, FormDraft> = {};
    for (const [name, form] of Object.entries(draft.forms)) {
      if (form && typeof form === 'object' && !Array.isArray(form) && formWorthKeeping(form)) forms[name] = form;
    }
    if (Object.keys(forms).length) out.forms = forms;
  }
  return out;
}

export function applyDraftAction(draft: RoomDraft, action: string, payload: Record<string, unknown> = {}): RoomDraft {
  if (action === 'finish' || action === 'abandon') return {};
  const form = draftFormForAction(action, payload);
  if (!form) return draft;
  if (form === 'composer') {
    // A successful send consumes the message and its quotes, while the room's
    // recipients, attachment mode and implementation settings remain selected.
    const composer = { ...draft.composer };
    delete composer.text;
    delete composer.quotes;
    // 0.9 (R252): 问问 X and the 补齐 choice last one message.
    delete composer.consult;
    delete composer.fill;
    return pruneRoomDraft({ ...draft, composer });
  }
  const forms = { ...draft.forms };
  delete forms[form];
  return pruneRoomDraft({ ...draft, forms });
}

function pruneProw(row: ProwDraft): ProwDraft | null {
  if (!row || typeof row.provider !== 'string' || !row.provider) return null;
  const out: ProwDraft = { provider: row.provider, mode: row.mode ?? null };
  if (row.model) out.model = row.model;
  if (row.thinking) out.thinking = row.thinking;
  return out;
}

export function pruneNewRoomDraft(draft: NewRoomDraft): NewRoomDraft {
  const out: NewRoomDraft = {};
  if (draft.projectDir?.trim()) out.projectDir = draft.projectDir;
  if (draft.typingProject) out.typingProject = true;
  if (draft.shortName?.trim()) out.shortName = draft.shortName;
  // R211: once `prows` exists it is authoritative; the 0.7 key list stays only for unread old drafts.
  const prows = Array.isArray(draft.prows) ? draft.prows.map(pruneProw).filter((r): r is ProwDraft => Boolean(r)) : null;
  if (prows?.length) out.prows = prows;
  else if (Array.isArray(draft.picked)) out.picked = draft.picked;
  const recorderCfg = draft.recorderCfg ? pruneProw(draft.recorderCfg) : null;
  if (recorderCfg) out.recorderCfg = recorderCfg;
  else if (draft.recorderKey) out.recorderKey = draft.recorderKey;
  if (draft.toAll === false) out.toAll = false;
  if (draft.to?.length) out.to = draft.to;
  if (draft.text?.trim()) out.text = draft.text;
  if (draft.advanced) out.advanced = true;
  if (draft.defaultMode && draft.defaultMode !== 'auto') out.defaultMode = draft.defaultMode;
  if (draft.askLimit?.trim()) out.askLimit = draft.askLimit;
  if (draft.reworkLimit?.trim()) out.reworkLimit = draft.reworkLimit;
  if (draft.tokenBudget?.trim()) out.tokenBudget = draft.tokenBudget;
  if (draft.contextSwapTokens?.trim()) out.contextSwapTokens = draft.contextSwapTokens;
  if (draft.recordDir?.trim()) out.recordDir = draft.recordDir;
  return out;
}

/** A host can type before the first disk read returns; the in-memory keystrokes win that merge. */
export function mergeRoomDraft(persisted: RoomDraft, current: RoomDraft): RoomDraft {
  return pruneRoomDraft({
    ...persisted,
    ...current,
    composer: persisted.composer || current.composer ? { ...persisted.composer, ...current.composer } : undefined,
    forms: persisted.forms || current.forms ? { ...persisted.forms, ...current.forms } : undefined,
  });
}

export function mergeNewRoomDraft(persisted: NewRoomDraft, current: NewRoomDraft): NewRoomDraft {
  return pruneNewRoomDraft({ ...persisted, ...current });
}
