// Host drafts (R48/R49). Not part of the room record: never written to JSONL, room.md, conclusions, packages or snapshots.
import fs from 'node:fs';
import path from 'node:path';
import { applyDraftAction, DRAFT_FORM_FOR_ACTION, type RoomDraft } from '../shared/core/drafts.ts';
import { dataHome } from './config.ts';
import { writeAtomic } from './store.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CHARS = 100_000;
const SPECIAL = new Set(['screen', 'new-room']);

export type DraftLog = (line: string) => void;

export function draftsDir(): string {
  return path.join(dataHome(), 'drafts');
}

export function draftPath(name: string): string {
  if (SPECIAL.has(name) || UUID.test(name)) return path.join(draftsDir(), `${name}.json`);
  throw new Error('草稿名无效');
}

// R84/R85: every draft carries a monotonically increasing version in a sidecar file so the
// draft body itself stays a plain object (a `version` key in it would leak into the form).
// `screen` is exempt from checking (R85): two windows navigating is not a conflict.
export function checkedDraft(name: string): boolean {
  return name === 'new-room' || UUID.test(name);
}

function versionPath(name: string): string {
  return `${draftPath(name)}.ver`;
}

export function draftVersion(name: string): number {
  if (!fs.existsSync(draftPath(name))) return 0;
  try {
    const v = Number(fs.readFileSync(versionPath(name), 'utf8').trim());
    if (Number.isInteger(v) && v >= 1) return v;
  } catch { /* legacy drafts have no version record: treated as 1 */ }
  return 1;
}

export type DraftWriteResult =
  | { ok: true; version: number }
  | { ok: false; conflict: true; version: number; data: Record<string, unknown> | null };

function writeVersion(name: string, version: number): void {
  writeAtomic(versionPath(name), String(version));
}

/** R84: checked drafts write only when baseVersion matches; a stale write reports the current version and content. */
export function putDraft(name: string, data: unknown, baseVersion: number | undefined, log?: DraftLog): DraftWriteResult {
  const checked = checkedDraft(name);
  const current = draftVersion(name);
  if (checked && (baseVersion ?? 0) !== current) return { ok: false, conflict: true, version: current, data: readDraft(name) };
  // R103: deterministic validation and serialization finish before the version moves, so a
  // refused write leaves the version untouched and the same window can retry unchanged.
  const prepared = serializeDraft(data);
  // R98: the version moves first, then the body. If the body write now fails the version
  // has still advanced — one window may see an extra conflict prompt — but the body can
  // never change while the version stays behind, which would let a stale window overwrite
  // the new content silently.
  if (checked) writeVersion(name, current + 1);
  writePrepared(name, prepared, log);
  return { ok: true, version: checked ? current + 1 : current };
}

/** R84: clear is checked the same way (T86). */
export function clearDraftChecked(name: string, form: string | undefined, baseVersion: number | undefined, log?: DraftLog): DraftWriteResult {
  const checked = checkedDraft(name);
  const current = draftVersion(name);
  if (checked && (baseVersion ?? 0) !== current) return { ok: false, conflict: true, version: current, data: readDraft(name) };
  // R98: same order as putDraft — bump the version before touching the body.
  const willWrite = fs.existsSync(draftPath(name)) || Boolean(form);
  const next = checked && willWrite ? current + 1 : current;
  if (checked && willWrite) writeVersion(name, next);
  clearDraft(name, form, log);
  return { ok: true, version: next };
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('草稿必须是对象');
  return value as Record<string, unknown>;
}

function summarize(name: string, data: Record<string, unknown>): string {
  const forms = data.forms && typeof data.forms === 'object' && !Array.isArray(data.forms) ? Object.keys(data.forms as object) : [];
  const keys = [...Object.keys(data).filter(k => k !== 'forms'), ...forms.map(f => `forms.${f}`)];
  const chars = JSON.stringify(data).length;
  return `draft ${name} keys=${keys.join(',') || '∅'} chars=${chars}`;
}

export function readDraft(name: string): Record<string, unknown> | null {
  const file = draftPath(name);
  if (!fs.existsSync(file)) return null;
  try {
    return asObject(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

// R103: deterministic validation (object shape, JSON round-trip, size cap) is separated from
// the durable write so callers can finish checking before they move the version.
function serializeDraft(data: unknown): { obj: Record<string, unknown>; text: string } {
  const obj = asObject(JSON.parse(JSON.stringify(data)));
  const text = JSON.stringify(obj);
  if (text.length > MAX_CHARS) throw new Error(`草稿 ${text.length} 字，超过上限 ${MAX_CHARS}`);
  return { obj, text };
}

function writePrepared(name: string, prepared: { obj: Record<string, unknown>; text: string }, log?: DraftLog): void {
  writeAtomic(draftPath(name), prepared.text);
  log?.(`draft write ${summarize(name, prepared.obj)}`);
}

export function writeDraft(name: string, data: unknown, log?: DraftLog): void {
  writePrepared(name, serializeDraft(data), log);
}

export function clearDraft(name: string, form?: string, log?: DraftLog): void {
  const file = draftPath(name);
  if (!fs.existsSync(file) && !form) {
    log?.(`draft clear ${name} keys=∅ chars=0`);
    return;
  }
  if (!form) {
    writeAtomic(file, '{}');
    log?.(`draft clear ${name} keys=∅ chars=2`);
    return;
  }
  const current = readDraft(name) ?? {};
  if (form === 'composer') delete current.composer;
  else if (current.forms && typeof current.forms === 'object' && !Array.isArray(current.forms)) {
    delete (current.forms as Record<string, unknown>)[form];
    if (!Object.keys(current.forms as object).length) delete current.forms;
  }
  writeAtomic(file, JSON.stringify(current));
  log?.(`draft clear ${summarize(name, current)}`);
}

/** After a successful action, consume its content and retain the room's selections. */
export function clearDraftForAction(roomId: string, action: string, log?: DraftLog): void {
  if (action === 'finish' || action === 'abandon') {
    clearDraft(roomId, undefined, log);
    return;
  }
  const form = FORM_FOR_ACTION[action];
  if (form === 'composer') {
    const current = readDraft(roomId);
    if (current) writeDraft(roomId, applyDraftAction(current as RoomDraft, action), log);
  } else if (form) clearDraft(roomId, form, log);
}

export const FORM_FOR_ACTION = DRAFT_FORM_FOR_ACTION;
