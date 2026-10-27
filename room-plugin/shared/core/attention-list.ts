import type {ControllerView} from './controller-view.ts';

// 0.16.0 fix: pill behavior and popover contents use the same list, including uncounted attention.
export function attentionEntries(view:Pick<ControllerView,'attention'|'pending'|'questions'>){
 return view.attention.flatMap(item=>{
  if(item.action==='question-answer')return view.questions?.some(q=>q.id===item.questionId)?[item]:[];
  if(item.action==='approve-batch')return view.pending.filter(p=>item.pendingIds?.includes(p.id)).map(p=>({...item,pendingIds:[p.id]}));
  return [item];
 });
}
