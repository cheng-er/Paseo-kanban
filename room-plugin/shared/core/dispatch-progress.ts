import { DISPATCH_STEPS, type ControllerRound, type ControllerState, type DispatchStep } from './controller.ts';

export interface DispatchProgressView {
  acceptedAt: string | null;
  outcome: 'in_progress' | 'sent' | 'pending_approval' | 'rejected' | 'aborted' | 'unknown' | 'failed';
  steps: {
    key: DispatchStep;
    state: 'todo' | 'current' | 'done' | 'failed' | 'skipped';
    startedAt: string | null;
    endedAt: string | null;
    detail: string | null;
  }[];
}

/** Approval and pre-plan rejection have no round yet. Never invent a round or a clock. */
export function unstartedDispatch(acceptedAt: string | null, outcome: DispatchProgressView['outcome']): DispatchProgressView {
  return { acceptedAt, outcome, steps: DISPATCH_STEPS.map(key => ({ key, state: 'todo', startedAt: null, endedAt: null, detail: null })) };
}

export function roundDispatchProgress(round: ControllerRound, workdir: string, pending?: ControllerState['pending'][number]): DispatchProgressView {
  const facts = round.dispatchProgress;
  const sent = !!facts?.sentAt || round.sent;
  const starts = Object.values(facts?.starts ?? {});
  // A later step start supersedes an earlier dispatch error; equal timestamps do not count as failure.
  const failed = !!facts?.lastError && starts.length > 0 && Date.parse(facts.lastError.ts) > Math.max(...starts.map(Date.parse));
  const outcome: DispatchProgressView['outcome'] = round.aborted ? 'aborted' : round.dispatchUnknown ? 'unknown'
    : sent ? 'sent' : failed ? 'failed' : facts?.rejectedAt || pending?.decision === false || pending?.dispatchError ? 'rejected'
    : pending?.decision === null ? 'pending_approval' : 'in_progress';
  const ended: Record<DispatchStep, string | null> = {
    config: facts?.configCheckedAt ?? null, workspace: facts?.workspaceReadyAt ?? null,
    session: round.startedAt, send: facts?.sentAt ?? null,
  };
  // Old ledgers can prove completion without containing an exact completion timestamp.
  // In particular round_workspace alone does not prove directory verification finished.
  const done: Record<DispatchStep, boolean> = {
    config: !!ended.config || !!round.startedAt || sent || !!round.receipt?.actual,
    workspace: !!ended.workspace || !facts?.starts.workspace && (!!round.startedAt || sent || !!round.receipt?.actual),
    session: !!round.startedAt || sent, send: sent,
  };
  const steps: DispatchProgressView['steps'] = DISPATCH_STEPS.map(key => {
    const skipped = key === 'workspace' && !round.newSession;
    const startedAt = facts?.starts[key] ?? null;
    return { key, state: skipped ? 'skipped' : done[key] ? 'done' : startedAt ? 'current' : 'todo',
      startedAt: skipped ? null : startedAt, endedAt: skipped ? null : ended[key],
      detail: key === 'config' ? round.receipt?.actual?.displayName ?? facts?.configDisplayName ?? null
        : key === 'workspace' && !skipped && (startedAt || round.workspaceId) ? workdir : null };
  });
  if (outcome === 'aborted') {
    const current = steps.findLast(step => step.state === 'current');
    if (current) { current.state = 'failed'; current.endedAt = facts?.abortedAt ?? null; }
  } else if (outcome === 'failed') {
    const index = steps.findLastIndex(step => step.startedAt !== null);
    const current = steps[index];
    current.state = 'failed'; current.endedAt = facts!.lastError!.ts;
    current.detail = [current.detail, facts!.lastError!.action].filter(Boolean).join('；');
    for (const step of steps.slice(index + 1)) {
      if (step.state !== 'skipped') step.state = 'todo';
    }
  }
  return { acceptedAt: round.acceptedAt ?? null, outcome, steps };
}
