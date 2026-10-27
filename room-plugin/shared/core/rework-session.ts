import type {ControllerView} from './controller-view.ts';

// F4-session: 接着做 can start a new session right from the sheet, like the dispatch picker.
// null = automatic: a new session when the original one is gone or has idled past the rule's limit.
export type ReworkSession=boolean|null;

type Round=ControllerView['lines'][number]['rounds'][number];

/** The round 接着做 continues from: the line's latest implementation round. */
export function reworkOriginal(view:ControllerView,lineId:string|null):Round|null{
 return view.lines.find(l=>l.id===lineId)?.rounds.filter(r=>r.role==='implementation').at(-1)??null;
}

/** Whether the original session has idled past `rules.policies.reworkIdleMs` (the server's reuse limit). */
export function reworkIdleTooLong(view:ControllerView,round:Pick<Round,'idleSince'>|null,now=Date.now()):boolean{
 const since=round?.idleSince?Date.parse(round.idleSince):NaN;
 return Number.isFinite(since)&&now-since>view.rules.policies.reworkIdleMs;
}

/** Whether this 接着做 goes to a new session; sent as the `new-session` option. */
export function reworkNewSession(view:ControllerView,lineId:string|null,choice:ReworkSession,now=Date.now()):boolean{
 const r=reworkOriginal(view,lineId);
 if(!r?.agentId)return true;
 return choice??reworkIdleTooLong(view,r,now);
}

/** The server's reuse refusal, pointed at the sheet's 会话 option. Other errors pass through. */
export function reworkErrorText(error:string|null|undefined):string|null{
 if(!error)return null;
 return /--new-session/.test(error)?'原会话闲置太久或上下文太满，不能沿用。请在「会话」里选「新会话」再派。':error;
}
