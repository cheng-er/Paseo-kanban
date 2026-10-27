import type {ControllerLineView} from './controller-view.ts';
export function canDeliveryNext(line:ControllerLineView|undefined,n:number|undefined):boolean {const r=line?.rounds.find(r=>r.n===n);return !!line&&!line.done&&line.current?.n===n&&!line.rounds.some(r=>r.role==='review')&&!!r?.checks?.length&&r.checks.every(c=>['passed','not-applicable'].includes(c.status));}
