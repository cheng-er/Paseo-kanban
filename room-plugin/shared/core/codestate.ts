// Differences between two project states (R13). Listed for the host, never judged.
import type { CodeState } from './record.ts';

export interface StateChange { path: string; change: 'added' | 'removed' | 'modified' }

/** Why a pair cannot be compared (R14): the room says this instead of claiming there is no difference. */
export type NotComparable = 'missing' | 'kind' | 'truncated' | 'history';

export interface StateDiff {
  headChanged: boolean;
  changes: StateChange[];
  comparable: boolean;
  reason: NotComparable | null;
  unreadable: number;
  /** R95: the two heads when they differ, for the 「期间有新提交」 line. */
  heads?: { from: string | null; to: string | null };
}

export function diffCodeStates(before: CodeState | null, after: CodeState | null): StateDiff {
  const unreadable = (before?.unreadable ?? 0) + (after?.unreadable ?? 0);
  if (!before || !after || before.kind === 'missing' || after.kind === 'missing') {
    return { headChanged: false, changes: [], comparable: false, reason: 'missing', unreadable };
  }
  if (before.kind !== after.kind) {
    return { headChanged: false, changes: [], comparable: false, reason: 'kind', unreadable };
  }
  // An incomplete scan on either side: the file list is partial, so a missing file proves nothing.
  if (before.truncated || after.truncated) {
    return { headChanged: false, changes: [], comparable: false, reason: 'truncated', unreadable };
  }
  const a = new Map((before.files ?? []).map(f => [f.path, f.sha256]));
  const b = new Map((after.files ?? []).map(f => [f.path, f.sha256]));
  const changes: StateChange[] = [];
  for (const [p, sha] of b) {
    if (!a.has(p)) changes.push({ path: p, change: sha === 'deleted' ? 'removed' : 'added' });
    else if (a.get(p) !== sha) changes.push({ path: p, change: sha === 'deleted' ? 'removed' : 'modified' });
  }
  for (const [p] of a) if (!b.has(p)) changes.push({ path: p, change: before.kind === 'git' ? 'modified' : 'removed' });
  const headChanged = before.kind === 'git' && before.head !== after.head;
  const heads = headChanged ? { from: before.head ?? null, to: after.head ?? null } : undefined;
  if (headChanged) {
    // R95: the worktree scan cannot see what was committed between the two captures. Without a
    // matching committed list the honest answer is 「对不上」, never 「没有差异」.
    const committed = after.committed;
    if (!committed || committed.base !== (before.head ?? null) || committed.error !== null || !committed.changes) {
      return { headChanged: true, changes: [], comparable: false, reason: 'history', unreadable, heads };
    }
    const merged = new Map<string, StateChange['change']>();
    for (const c of committed.changes) merged.set(c.path, c.change);
    for (const c of changes) {
      const prev = merged.get(c.path);
      if (prev === undefined) merged.set(c.path, c.change);
      else if (c.change === 'removed') merged.set(c.path, 'removed');
      else if (prev !== c.change) merged.set(c.path, prev === 'added' ? 'added' : 'modified');
    }
    const out = [...merged.entries()].map(([path, change]) => ({ path, change })).sort((x, y) => x.path.localeCompare(y.path));
    return { headChanged: true, changes: out, comparable: true, reason: null, unreadable, heads };
  }
  changes.sort((x, y) => x.path.localeCompare(y.path));
  return { headChanged, changes, comparable: true, reason: null, unreadable };
}

// R14: an incomplete or mismatched capture is said out loud, never shown as「没有差异」.
export const NOT_COMPARABLE: Record<NotComparable, string> = {
  missing: '无法比较（缺少验收前或验收后的项目状态）',
  kind: '无法比较（两次采集的项目类型不同）',
  truncated: '采集不完整，不能比较',
  history: '无法比较（两次采集之间的提交历史对不上）',
};

/** R95: the one extra line a comparable diff gets when commits happened between the captures. */
export function commitLine(diff: StateDiff): string | null {
  if (!diff.comparable || !diff.headChanged || !diff.heads) return null;
  const short = (h: string | null) => (h ? h.slice(0, 7) : '（无提交）');
  return `期间有新提交：${short(diff.heads.from)} → ${short(diff.heads.to)}`;
}

/** The lines a page shows for a diff: the changes, or why there is nothing to compare, plus unreadable files. */
export function diffLines(diff: StateDiff): string[] {
  const out = diff.changes.length
    ? diff.changes.map(c => `${c.change === 'added' ? '新增' : c.change === 'removed' ? '删除' : '修改'} ${c.path}`)
    : [diff.comparable ? '没有差异' : NOT_COMPARABLE[diff.reason ?? 'missing']];
  const committed = commitLine(diff);
  if (committed) out.push(committed);
  if (diff.unreadable) out.push(`${diff.unreadable} 个文件无法读取，没有参与比较。`);
  return out;
}
