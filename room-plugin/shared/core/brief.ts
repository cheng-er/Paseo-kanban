// 0.10 (R406): 项目简报 — the stable part of the room (constraints verbatim, the opening question,
// the current summary) as a Markdown file in the record directory. It is generated from the record,
// never edited by hand: the record stays the one source, and a new version is written whenever one
// of the three changes. A new session's first package (the rebuild) is organized from the same text.
import type { PinRef } from './record.ts';
import { activePins, briefConstraints, currentSummary, openingText, summaryRevision } from './context.ts';
import type { BriefState, PinState, RoomState } from './state.ts';

export const BRIEF_FILE = '项目简报.md';
export const BRIEF_NOTE = '这是讨论室根据记录生成的，改动请在讨论室里操作（钉住或撤销约束、更正摘要），简报会跟着更新。';

/** What the brief has to show now. */
export interface BriefBasis { pins: PinRef[]; summaryRevision: number | null; openingSeq: number | null }

export function briefBasis(state: RoomState): BriefBasis {
  return {
    pins: activePins(state).map(p => ({ pin_id: p.id, version: p.version })),
    summaryRevision: currentSummary(state)?.revision ?? null,
    openingSeq: state.hostMessages[0]?.seq ?? null,
  };
}

function samePins(a: readonly PinRef[], b: readonly PinRef[]): boolean {
  const key = (x: readonly PinRef[]) => x.map(p => `${p.pin_id}@${p.version}`).sort().join(',');
  return key(a) === key(b);
}

export function sameBasis(brief: BriefState | BriefBasis | null | undefined, basis: BriefBasis): boolean {
  if (!brief) return false;
  return samePins(brief.pins, basis.pins) && brief.summaryRevision === basis.summaryRevision && brief.openingSeq === basis.openingSeq;
}

/** A brief is written once the room has its opening question, and again whenever the basis moved. */
export function briefDue(state: RoomState): boolean {
  if (!state.protocol || state.closed || !state.hostMessages.length) return false;
  return !sameBasis(state.briefs.at(-1), briefBasis(state));
}

/** The newest brief version that shows exactly this basis (a rebuild records which one it follows); null when none does. */
export function briefFor(state: RoomState, basis: BriefBasis): BriefState | null {
  return [...state.briefs].reverse().find(b => sameBasis(b, basis)) ?? null;
}

/** One sentence: what this version changed against the previous one. */
export function briefChange(state: RoomState, basis: BriefBasis, reason: 'basis' | 'file'): string {
  const last = state.briefs.at(-1);
  if (!last) return '第一版：约束、开场问题和当前摘要。';
  if (reason === 'file') return '简报文件缺失或被改动过，按记录重新生成。';
  const parts: string[] = [];
  const before = new Map(last.pins.map(p => [p.pin_id, p.version]));
  const now = new Map(basis.pins.map(p => [p.pin_id, p.version]));
  const added = [...now.keys()].filter(id => !before.has(id)).length;
  const removed = [...before.keys()].filter(id => !now.has(id)).length;
  if (added || removed) parts.push(`约束${added ? `新增 ${added} 条` : ''}${added && removed ? '、' : ''}${removed ? `撤销或替代 ${removed} 条` : ''}`);
  if (last.summaryRevision !== basis.summaryRevision) parts.push(basis.summaryRevision ? `摘要更新为第 ${basis.summaryRevision} 版` : '摘要清空');
  if (last.openingSeq !== basis.openingSeq) parts.push('开场问题变了');
  return parts.length ? `${parts.join('；')}。` : '内容与上一版相同。';
}

function pinsOf(state: RoomState, refs: readonly PinRef[]): PinState[] {
  return refs.map(r => state.pins.find(p => p.id === r.pin_id)).filter((p): p is PinState => Boolean(p)).sort((a, b) => a.sourceSeq - b.sourceSeq);
}

/**
 * 0.10 r1 (U2): the file split for 资料 · 项目简报 — the page shows version, time and the note in its own
 * header, so the file's header lines are left out: `body` starts at the first section; `change` is the
 * header's 「这版改了什么」.
 */
export function briefParts(text: string): { change: string | null; body: string } {
  const change = text.match(/^- 这版改了什么：(.+)$/m)?.[1].trim() ?? null;
  const at = text.search(/^## /m);
  return { change, body: at >= 0 ? text.slice(at).trim() : text.trim() };
}

/** The whole file. `ts` is the generation time, already formatted by the caller. */
export function briefMarkdown(state: RoomState, basis: BriefBasis, version: number, ts: string, change: string): string {
  const pins = pinsOf(state, basis.pins);
  const summary = summaryRevision(state, basis.summaryRevision);
  const lines = [
    `# 项目简报 · ${state.shortName}`,
    '',
    `> ${BRIEF_NOTE}`,
    '',
    `- 版本：第 ${version} 版`,
    `- 生成时间：${ts}`,
    `- 这版改了什么：${change}`,
    '',
    '## 约束',
    '',
    ...(pins.length ? briefConstraints(state, pins) : ['（没有生效的约束）']),
    '',
    '## 开场问题',
    '',
    openingText(state, basis.openingSeq) ?? '（还没有开场问题）',
    '',
    '## 当前摘要',
    '',
    summary ? `（第 ${summary.revision} 版，覆盖到 seq ${summary.throughSeq}）\n\n${summary.text.trim()}` : '（还没有摘要）',
    '',
  ];
  return lines.join('\n');
}
