// 0.10 (R403/R404): sessions made for one job — a dispatch's own verifier, the recorder of one
// summary — are archived once the job is over. Whether a session still owes that archive is read
// from the record alone, so a worker that stopped between the Paseo call and the sessions_archived
// line finishes it after a restart, and never takes the archive for an outside removal.
import type { ArchiveReason } from './record.ts';
import type { LiveStatus } from './flow.ts';
import { isOpenPhase, RECORDER_ID, relayById, type DispatchState, type ParticipantState, type RoomState } from './state.ts';

export interface OneShotDebt { participantId: string; agentIds: string[]; reason: Extract<ArchiveReason, 'recorder_done' | 'relay_done'> }

/** A sessions_archived line already names this session (a failure listed on it is reported, not retried). */
export function archivedInRecord(state: RoomState, agentId: string): boolean {
  return state.sessionArchives.some(a => a.agentIds.includes(agentId));
}

function openOn(state: RoomState, p: ParticipantState): boolean {
  return p.dispatches.some(seq => { const d = state.dispatches[seq]; return Boolean(d) && isOpenPhase(d.phase); });
}

/** The session's job is over: its dispatch closed (a verifier), or no summary is being written in it (a one-shot recorder session). */
export function oneShotDone(state: RoomState, p: ParticipantState): boolean {
  if (p.role === 'verifier' && p.relayId) return Boolean(relayById(state, p.relayId)?.closed) && !openOn(state, p);
  if (p.participant_id === RECORDER_ID) return p.sessionChangeReason === 'one_shot' && !openOn(state, p);
  return false;
}

/**
 * 0.10 (R404): the recorder's current session can take this summary package — it is a one-shot
 * session no other summary has landed on (a resend of the same package keeps it), still open.
 * Otherwise the package gets a session of its own (a resident session of an older room included).
 */
export function recorderSessionFor(state: RoomState, d: DispatchState, live: LiveStatus | undefined): boolean {
  const p = state.recorder;
  if (!p?.agentId || p.sessionChangeReason !== 'one_shot' || p.archived || live === 'closed' || live === 'missing') return false;
  return !p.dispatches.some(seq => seq !== d.seq && state.dispatches[seq]?.acceptedRecorded && state.dispatches[seq].agentId === p.agentId);
}

/** Sessions of finished jobs the record has not archived yet, and the reason each line will carry. */
export function oneShotDebts(state: RoomState): OneShotDebt[] {
  const out: OneShotDebt[] = [];
  for (const p of state.executors) {
    if (p.role !== 'verifier' || p.removed || !oneShotDone(state, p)) continue;
    const ids = p.agentIds.filter(id => !archivedInRecord(state, id));
    if (ids.length) out.push({ participantId: p.participant_id, agentIds: ids, reason: 'relay_done' });
  }
  const r = state.recorder;
  if (r && !r.removed) {
    const current = r.agentId && oneShotDone(state, r) ? [r.agentId] : [];
    const ids = [...new Set([...r.retiredAgentIds, ...current])].filter(id => !archivedInRecord(state, id));
    if (ids.length) out.push({ participantId: RECORDER_ID, agentIds: ids, reason: 'recorder_done' });
  }
  return out;
}
