import {blend} from './task-colors.ts';
import {Pressable,Text,View} from 'react-native';
import type {AttentionItem} from '../shared/core/controller-attention.ts';
import type {ControllerView} from '../shared/core/controller-view.ts';
import {CardIcon} from './dispatch-steps.tsx';
import {Button,type usePalette} from './ui.tsx';
import {questionContent} from './question-content.tsx';

type Actions={button?:typeof Button;inline?:boolean;board?:boolean;onText?:()=>void;run:(action:'approve'|'reject'|'task'|'pending-retry'|'question-answer',payload:Record<string,unknown>)=>unknown;openRoom:()=>void;openAgent:(id?:string)=>void;approvePeek:(ids:string[])=>void;notice:(id?:string)=>void;detail:(id?:string)=>void};
// 0.16.0: the panel and composer popover share the attention whitelist and row descriptions.
export function attentionRows(view:ControllerView,item:AttentionItem,p:ReturnType<typeof usePalette>,a:Actions){
 if(item.action==='question-answer'){const q=view.questions?.find(q=>q.id===item.questionId);return q?[<View key={item.id} style={{paddingVertical:11,paddingHorizontal:14,gap:8,...(a.board||a.inline?{backgroundColor:p.t.warnSoft,borderBottomWidth:1,borderBottomColor:blend(p.t.warn,p.t.border,0.18)}:{})}} testID={'wait-'+item.id}><Pressable accessibilityRole={a.onText?'button':undefined} onPress={a.onText} style={p.row}><CardIcon icon="CircleHelp" tone="warn" size={26}/><Text style={[p.strong,{flex:1}]}>{item.title}</Text></Pressable><View style={a.board||a.inline?{paddingLeft:34}:undefined}>{questionContent(q,p,false,key=>a.run('question-answer',{question:q.id,key}),a.button,!!(a.board||a.inline))}</View></View>]:[];}
 const RowButton=a.button??Button;
 const row=(key:string,icon:string,title:string,sub:string,buttons:{label:string;primary?:boolean;disabled?:boolean;onPress:()=>unknown}[],onPress?:()=>void,details?:string)=><View key={key} style={{flexDirection:'row',alignItems:a.inline||a.board?'flex-start':'center',...(a.inline||a.board?{flexWrap:'wrap' as const}:{}),gap:10,paddingVertical:11,paddingHorizontal:14,backgroundColor:a.board||a.inline?p.t.warnSoft:p.t.bg,...(a.board||a.inline?{borderBottomWidth:1,borderBottomColor:blend(p.t.warn,p.t.border,0.18)}:{})}} testID={'wait-'+key}>
  <Pressable testID={'wait-'+key+'-text'} accessibilityRole={a.onText||onPress?'button':undefined} disabled={!a.onText&&!onPress} accessibilityLabel={title} onPress={a.onText??onPress} style={[p.row,{flex:1,minWidth:0,gap:10}]}><CardIcon icon={icon} tone="warn" size={26}/><View style={{flex:1,minWidth:0}}><Text style={{fontSize:13,lineHeight:18,fontWeight:'600',color:p.t.fg}} numberOfLines={a.inline?undefined:1}>{title}</Text><Text style={p.faint} numberOfLines={2}>{sub}</Text>{details?<Text style={p.small}>{details}</Text>:null}</View></Pressable>
  <View style={[p.row,{flexWrap:'wrap',gap:6}]}>{buttons.map(b=><RowButton key={b.label} size="sm" kind={b.primary?'primary':'secondary'} label={b.label} disabled={b.disabled} onPress={b.onPress}/>)}</View>
 </View>;
 const requests=view.pending.filter(r=>item.pendingIds?.includes(r.id));
 if(item.action==='approve-batch'&&requests.length)return requests.map(r=>row(item.id+'-'+r.id,'Hand',r.input.title,`${r.config?.alias??''}${r.config?.alias?'档 · ':''}派前要你点头`,a.inline||a.board?[
  {label:'批准',primary:true,disabled:view.paused,onPress:()=>a.run('approve',{pendingId:r.id})},
  {label:'不派',onPress:()=>a.run('reject',{pendingId:r.id,reason:'主持人在输入框旁选择不派'})},
  {label:'看看',onPress:a.board?()=>a.approvePeek([r.id]):a.openRoom},
 ]:[{label:'看看',onPress:()=>a.approvePeek([r.id])}],a.inline?undefined:()=>a.approvePeek([r.id])));
 if(item.action==='task-confirm'){
  const t=view.tasks?.find(t=>t.id===item.taskId);
  return [row(item.id,'ListChecks',item.title,`${t&&t.revision>1?`第 ${t.revision} 版 · `:'新任务 · '}${t?.stages.length??0} 个阶段 · 待你确认`,[
   {label:a.inline?'开始':'确认',primary:true,onPress:()=>a.run('task',{op:'confirm',task:item.taskId,revision:item.revision})},
   ...(a.inline||a.board?[{label:'不建',onPress:()=>a.run('task',{op:'decline',task:item.taskId})}]:[]),
  ],undefined,a.board&&t?[t.stages.map((s,i)=>`${i+1}. ${s.name}`).join(' · '),t.note?`总控说：${t.note}`:''].filter(Boolean).join('\n'):undefined)];
 }
 if(item.action==='open-agent')return [row(item.id,'ShieldCheck',item.title,'去会话里处理',[{label:a.inline?'去会话':'看看',onPress:()=>a.openAgent(item.agentId)}])];
 if(a.inline)return [row(item.id,item.kind==='quiet'?'Clock':'CircleAlert',item.title,'在任务台里核对',[{label:'看看',onPress:a.openRoom}])];
 if(item.action==='notice-decision')return [row(item.id,'Send',item.title,'送达不明，等你核对',[{label:'处理',onPress:()=>a.notice(item.noticeId)}])];
 if(item.action==='pending-retry')return [row(item.id,'Send',item.title,'派出结果未知，按原编号核对',[{label:'核对并重试',primary:true,onPress:()=>a.run('pending-retry',{pendingId:item.pendingIds?.[0]})}])];
 return [row(item.id,item.kind==='quiet'?'Clock':'CircleAlert',item.title,item.kind==='quiet'?'运行中但没动静':'核对后在这里处理',[{label:'看看',onPress:()=>a.detail(item.lineId)}])];
}
