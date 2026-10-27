// 0.15 任务台: a controller conversation carries several tasks, each with its own stages.
// Pure facts, reducer helpers and checks; no daemon or filesystem access belongs here.

export type TaskStatus = 'proposed' | 'active' | 'done' | 'dropped' | 'declined';
/** Who moved a task: the controller by command, the host from the panel, or a dispatch that named a later stage. */
export type TaskActor = 'controller' | 'host' | 'dispatch';
/** spentMs: time in finished visits only; a stage re-entered after going back keeps adding up. */
export interface TaskStage { id: string; name: string; added: boolean; enteredAt: string | null; endedAt: string | null; spentMs: number; completed?: boolean }
export interface UnregisteredSubagent { callId: string; title: string; at: string; stageId: string | null }
export interface ControllerTask {
  id: string; n: number; title: string; note: string; revision: number; status: TaskStatus;
  stages: TaskStage[]; current: string | null; nextStage: number;
  proposedAt: string; revisedAt: string | null; confirmedAt: string | null; endedAt: string | null;
  /** Why the task was dropped, or the host's note when it was revised. */
  reason: string | null;
  /** Native sub-agents the controller opened while this task's stage was the latest one entered. */
  unregistered: UnregisteredSubagent[];
}
export interface TaskStageSpec { id: string; name: string }

export const TASK_LIMITS = { title: 60, stage: 40, note: 300, stages: 12, reason: 200 } as const;
export const TASK_ID = /^T[1-9][0-9]{0,3}$/;
export const STAGE_ID = /^(T[1-9][0-9]{0,3})\.([1-9][0-9]{0,2})$/;
/** Default for 「卡住」: the current stage has not moved for this long. */
export const STAGE_STUCK_MS = 45 * 60_000;

const chars = (text: string) => Array.from(text).length;
export function taskIdOfStage(stageId: string): string | null { return STAGE_ID.exec(stageId)?.[1] ?? null; }
export function findTask(tasks: readonly ControllerTask[] | undefined, id: string): ControllerTask | undefined {
  return tasks?.find(t => t.id === id.trim().toUpperCase());
}
export function findStage(tasks: readonly ControllerTask[] | undefined, stageId: string): { task: ControllerTask; stage: TaskStage; index: number } | undefined {
  const id = stageId.trim().toUpperCase(), task = findTask(tasks, taskIdOfStage(id) ?? '');
  const index = task ? task.stages.findIndex(s => s.id === id) : -1;
  return task && index >= 0 ? { task, stage: task.stages[index]!, index } : undefined;
}
export function stageIds(taskId: string, count: number): string[] { return Array.from({ length: count }, (_, i) => `${taskId}.${i + 1}`); }

/** One problem, or null. Names are trimmed by the caller before this check. */
export function checkTitle(title: string): string | null {
  if (!title.trim()) return '任务标题不能为空';
  if (chars(title) > TASK_LIMITS.title) return `任务标题不能超过 ${TASK_LIMITS.title} 字`;
  return null;
}
export function checkStageNames(names: readonly string[]): string | null {
  if (!names.length) return '至少要有 1 个阶段（每个阶段一个 --step）';
  if (names.length > TASK_LIMITS.stages) return `阶段不能超过 ${TASK_LIMITS.stages} 个`;
  for (const name of names) {
    if (!name.trim()) return '阶段名称不能为空';
    if (chars(name) > TASK_LIMITS.stage) return `阶段名称不能超过 ${TASK_LIMITS.stage} 字：${name}`;
  }
  if (new Set(names.map(n => n.trim())).size !== names.length) return '阶段名称不能重复';
  return null;
}
export function checkNote(note: string): string | null { return chars(note) > TASK_LIMITS.note ? `说明不能超过 ${TASK_LIMITS.note} 字` : null; }
export function checkReason(reason: string, required: boolean): string | null {
  if (required && !reason.trim()) return '请写一句原因（--reason）';
  return chars(reason) > TASK_LIMITS.reason ? `原因不能超过 ${TASK_LIMITS.reason} 字` : null;
}

export function newTask(id: string, n: number, title: string, note: string, stages: readonly TaskStageSpec[], at: string): ControllerTask {
  return { id, n, title, note, revision: 1, status: 'proposed', stages: stages.map(s => freshStage(s, false)),
    current: null, nextStage: stages.length + 1, proposedAt: at, revisedAt: null, confirmedAt: null, endedAt: null, reason: null, unregistered: [] };
}
export function freshStage(spec: TaskStageSpec, added: boolean): TaskStage { return { id: spec.id, name: spec.name, added, enteredAt: null, endedAt: null, spentMs: 0, completed: false }; }
function leaveStage(stage: TaskStage, at: string): void {
  stage.endedAt = at;
  if (stage.enteredAt) stage.spentMs += Math.max(0, Date.parse(at) - Date.parse(stage.enteredAt));
}
/** Time spent in a stage so far, the visit still in progress included. */
export function stageSpentMs(stage: TaskStage, now = Date.now()): number {
  return stage.spentMs + (stage.enteredAt && stage.endedAt === null ? Math.max(0, now - Date.parse(stage.enteredAt)) : 0);
}
/** Stage and task time in the 任务台 words: 「不到 1 分」「32 分」「1:24」(hours:minutes). */
export function fmtSpan(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return '不到 1 分';
  return minutes < 60 ? `${minutes} 分` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
/** End the visit in either direction; only forward progress completes it. A rollback reopens later work. */
export function enterStage(task: ControllerTask, stageId: string, at: string): void {
  const previous = task.stages.find(s => s.id === task.current);
  const from = stageIndexOf(task, task.current), to = stageIndexOf(task, stageId);
  if (previous && previous.id !== stageId && previous.endedAt === null) { leaveStage(previous, at); previous.completed = to > from; }
  if (to < from) for (const stage of task.stages.slice(to)) stage.completed = false;
  const target = task.stages.find(s => s.id === stageId);
  if (target) { target.enteredAt = at; target.endedAt = null; target.completed = false; }
  task.current = stageId;
}
export function closeTask(task: ControllerTask, status: 'done' | 'dropped' | 'declined', at: string, reason: string | null = null): void {
  const current = task.stages.find(s => s.id === task.current);
  if (current && current.endedAt === null) { leaveStage(current, at); current.completed = status === 'done'; }
  task.status = status; task.endedAt = at; task.current = null;
  if (reason !== null) task.reason = reason;
}
export function stageIndexOf(task: ControllerTask, stageId: string | null): number { return stageId ? task.stages.findIndex(s => s.id === stageId) : -1; }
/** Shared by the CLI and task cards. endedAt alone records time, not successful completion. */
export function taskStageState(task: ControllerTask, stage: TaskStage): 'done' | 'current' | 'todo' | 'skipped' {
  if (stage.id === task.current) return 'current';
  if (stage.completed ?? !!stage.endedAt) return 'done';
  return task.status === 'active' || task.status === 'proposed' ? 'todo' : 'skipped';
}
/** Moving forward past stages never entered usually means the controller did its own stage without `task goto`; say so in the reply. */
export function skippedStageNote(task: ControllerTask, targetId: string): string {
  const missed = task.stages.slice(stageIndexOf(task, task.current) + 1, stageIndexOf(task, targetId)).filter(s => !s.enteredAt).map(s => s.id);
  return missed.length ? `注意：${missed.join('、')} 没登记进入过就跳过了；自己做的阶段先 task goto 再做，别直接跳到后面。` : '';
}
export function isLastStage(task: ControllerTask): boolean { return stageIndexOf(task, task.current) === task.stages.length - 1; }
/** The task whose current stage was entered most recently: where an untracked controller action most likely belongs. */
export function latestActiveStage(tasks: readonly ControllerTask[] | undefined): { task: ControllerTask; stage: TaskStage } | null {
  let best: { task: ControllerTask; stage: TaskStage } | null = null;
  for (const task of tasks ?? []) {
    if (task.status !== 'active') continue;
    const stage = task.stages.find(s => s.id === task.current);
    if (stage?.enteredAt && (!best || Date.parse(stage.enteredAt) > Date.parse(best.stage.enteredAt!))) best = { task, stage };
  }
  return best;
}

export const TASK_ACTIONS = ['new', 'steps', 'goto', 'add', 'done', 'drop', 'ls', 'show'] as const;
export type TaskAction = typeof TASK_ACTIONS[number];
/** The right way to write each action; every task error quotes it. */
export const TASK_USAGE: Record<TaskAction, string> = {
  new: 'task new "标题" --step 阶段1 --step 阶段2 … [--note 说明]',
  steps: 'task steps T5 --step 阶段1 --step 阶段2 … [--note 说明]（只在主持人确认前）',
  goto: 'task goto T3.2 [--reason 原因]（往回走必须写原因）',
  add: 'task add T3 "阶段名" [--after T3.2]',
  done: 'task done T3 [--skip-rest]',
  drop: 'task drop T3 --reason 原因',
  ls: 'task ls',
  show: 'task show T3',
};
/** A missing or unknown action: name the actions and how each is written. */
export const TASK_ACTION_ERROR = `task 只认 ${TASK_ACTIONS.join(' / ')}。正确写法：${TASK_ACTIONS.map(a => TASK_USAGE[a]).join('；')}`;

/** One line the controller reads back after every task command; also used in errors. */
export function taskLine(task: ControllerTask): string {
  const status = { proposed: `待主持人确认（第 ${task.revision} 版）`, active: '进行中', done: '已完成', dropped: '已放弃', declined: '主持人不建' }[task.status];
  const cur = stageIndexOf(task, task.current);
  const stages = task.stages.map(s => `${s.id} ${s.name}${{done:' ✓',current:' ●',todo:'',skipped:'（已跳过）'}[taskStageState(task,s)]}${s.added ? '（新加）' : ''}`).join(' / ');
  const where = cur >= 0 ? ` · 当前 ${task.stages[cur]!.id} ${task.stages[cur]!.name}（${cur + 1}/${task.stages.length}）` : '';
  return `${task.id} ${task.title} · ${status}${where} · 阶段：${stages}`;
}
