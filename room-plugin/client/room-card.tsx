import {lineColor,statusColor} from './task-colors.ts';
import {rejectBatch} from '../shared/core/reject-batch.ts';
import {questionContent} from './question-content.tsx';
import {RoundChoice} from './round-choice.tsx';
import {reworkNewSession,reworkErrorText,type ReworkSession} from '../shared/core/rework-session.ts';
import {RoundReceipt} from './round-receipt.tsx';
import type {PluginClientContext,PluginTimelineItemProps} from '@getpaseo/plugin/client';
import {Icon} from '@getpaseo/plugin/client/react-native';
import {ControllerBanner} from './controller-banner.tsx';
import {useState,type ReactNode} from 'react';
import {Text,View} from 'react-native';
import {readRoomCard} from '../shared/core/room-cards.ts';
import {canDeliveryNext} from '../shared/core/delivery-next.ts';
import {cardRecordedTime} from '../shared/core/card-time.ts';
import {useControllerActions} from './controller-api.ts';
import {openRoomView} from './panel-target.ts';
import {TaskBoardStyleScope,BusinessGate,Button,Field,Markdownish,MenuButton,PaletteProvider,Pill,PopoverHost,Sheet,Tile,fmtDuration,usePalette} from './ui.tsx';
import {Boundary} from './boundary.tsx';
import {readOnlyExplanation,decidedElsewhereText} from '../shared/core/controller-presentation.ts';
import {useVerifiedRoom} from './verified-room.ts';
import {ConnectionBanner} from './connection-banner.tsx';
import {useLiveElapsed,useSecondTick} from './tick.ts';
import {Card,CardBody as CardSection,CardFoot,CardHead,CardLine,MetaRow} from './card.tsx';
import {DispatchSteps} from './dispatch-steps.tsx';
import {DispatchDetail} from './dispatch-detail.tsx';
import {ChecksBadge} from './check-badge.tsx';
import {fmtSpan} from '../shared/core/tasks.ts';
import {actionText,dispatchSettled,fmtWait} from '../shared/core/dispatch-ui.ts';
import type {ControllerRoundView,ControllerView} from '../shared/core/controller-view.ts';

export function RoomCard(props:PluginTimelineItemProps&{client:PluginClientContext}){
 const data=readRoomCard(props.item.data),verified=useVerifiedRoom(props.host.id,data?.roomId??null);
 // F5-N3: the card hosts its own menus, and a part that fails to render no longer takes the whole card with it.
 return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><TaskBoardStyleScope><PopoverHost allowGrow style={{alignSelf:'stretch'}}><Boundary fallback={(error,retry)=><Failed what="这张卡片" error={error} retry={retry}/>}>{data?<CardBody {...props} data={data} verified={verified}/>:<View style={{padding:12,borderWidth:1,borderColor:props.theme.colors.statusWarning,borderRadius:10}}><Text style={{color:props.theme.colors.foreground}}>任务台卡片格式无法识别，请更新插件；操作已停用。</Text></View>}</Boundary></PopoverHost></TaskBoardStyleScope></PaletteProvider>;
}
function Failed({what,error,retry}:{what:string;error:Error;retry:()=>void}){
 const p=usePalette();
 return <View style={{padding:10,gap:6,borderWidth:1,borderColor:p.t.warnLine,borderRadius:10}} testID="room-card-failed"><Text style={[p.small,{color:p.t.warn}]}>{what}没能显示：{error.message}</Text><Button label="重试" kind="ghost" size="sm" business={false} onPress={retry}/></View>;
}
/** Cards whose 派发详情 is open, by card identity; module-level so a remount keeps it. */
const openDetails=new Set<string>();
const safe=(children:ReactNode)=><Boundary fallback={(error,retry)=><Failed what="这部分" error={error} retry={retry}/>}>{children}</Boundary>;

function CardBody({data,verified,...props}:PluginTimelineItemProps&{client:PluginClientContext;data:NonNullable<ReturnType<typeof readRoomCard>>;verified:ReturnType<typeof useVerifiedRoom>}){
 const p=usePalette(),view=verified.view,actions=useControllerActions(data.roomId,view?.baseSeq);
 const [full,setFull]=useState(false),[reject,setReject]=useState<string[]|null>(null),[reason,setReason]=useState(''),[rework,setRework]=useState(false),[reworkReason,setReworkReason]=useState(''),[tier,setTier]=useState(''),[model,setModel]=useState(''),[session,setSession]=useState<ReworkSession>(null);
 // v4.1 s4: the detail toggle survives a remount (switching theme remounts timeline items).
 const detailKey=data.roomId+'|'+data.type+'|'+(data.lineId??'')+'|'+(data.round??'')+'|'+(data.batchId??'');
 const [detail,setDetailState]=useState(()=>openDetails.has(detailKey));
 const setDetail=(open:boolean)=>{if(open)openDetails.add(detailKey);else openDetails.delete(detailKey);setDetailState(open);};
 const [confirmCancel,setConfirmCancel]=useState(false),[confirmAbandon,setConfirmAbandon]=useState(false);
 const livePending=new Set(view?.pending?.map(r=>r.id)??[]),pending=data.rows?.filter(r=>r.approved===null&&livePending.has(r.id))??[];
 const disabled=verified.stale||!view?.health.ready||view.closed||view.controller.agentId!==props.agentId||actions.pending;
 const run=async(action:Parameters<typeof actions.run>[0],payload:Record<string,unknown>,base=view?.baseSeq??0)=>{if(!actions.isWritable()||!verified.isFresh()||!view||view.closed||view.controller.agentId!==props.agentId)return false;const ok=await actions.run(action,payload,base);void verified.refresh();return ok;};
 const openRoom=(line?:string)=>{if(!verified.isFresh()||!view?.controller.workspaceId)return;openRoomView(props.client,{host:props.host.id,room:data.roomId,agentId:props.agentId,workspaceId:view.controller.workspaceId,compact:props.layout.compact,line,from:props.agentId});},openPanel=()=>openRoom(data.lineId||undefined);
 const line=view?.lines?.find(l=>l.id===data.lineId);
 const round=line?.rounds?.find(r=>r.n===data.round);
 const deliveryRework=!!round?.sent&&canDeliveryNext(line,data.round);
 const receipt=round?.receipt??null;
 if(data.type==='question'&&data.question){
  const q=view?.questions?.find(q=>q.id===data.question!.id)??data.question;
  return <Card statusColor={statusColor(p.t,q.answer?'done':'question')} testID={`room-card-question-${q.id}`} attn={q.answer===null}><CardSection compact={props.layout.compact}><CardHead icon="CircleHelp" tone={q.answer?'muted':'warn'} title={data.title}/>{questionContent(q,p,disabled,key=>void run('question-answer',{question:q.id,key}),undefined,true)}{actions.error?<Text style={[p.small,{color:p.t.danger}]}>{actions.error}</Text>:null}{verified.stale?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()}/>:null}</CardSection></Card>;
 }
 if(data.type==='connection'){
  if(!verified.connectionMessage&&!verified.connectionSeen)return null;
  const show=()=>{if(!view?.controller.workspaceId||!view.controller.agentId)return;openRoomView(props.client,{host:props.host.id,room:data.roomId,agentId:view.controller.agentId,workspaceId:view.controller.workspaceId,compact:props.layout.compact,from:props.agentId});};
  return <View testID="room-card-connection" style={{padding:10,gap:8,borderRadius:8,borderWidth:1,borderColor:p.t.warnLine,backgroundColor:p.t.warnSoft}}><Text style={[p.strong,{color:p.t.warn}]}>{verified.connectionMessage??'已恢复'}</Text>{verified.connectionMessage?<Button label="查看" kind="ghost" disabled={!view?.controller.workspaceId} onPress={show}/>:null}</View>;
 }
 // F4-N2: only the card written for the current silence episode shows the live banner and buttons;
 // a recovered card stays history even when a later episode starts.
 const liveAlert=data.type==='controller-alert'&&!!view?.controllerBanner&&(data.episode?data.episode===view.controllerBanner.fact.episode:!!data.active);
 const alertView=view&&!liveAlert?{...view,controllerBanner:null}:view;
 if(data.type==='controller-alert')return <View testID="room-card-controller-alert" style={{padding:10,gap:8,borderRadius:8,borderWidth:1,borderColor:p.t.warnLine,backgroundColor:p.t.warnSoft}}>{data.active&&data.title==='重启中'?<Text style={p.strong}>重启中</Text>:null}{view?<View style={{gap:8}}>{data.active&&liveAlert?null:data.active&&!view.controllerBanner?<Text style={p.strong}>总控已恢复，可以关掉这个框。</Text>:<Text style={p.strong}>{data.title}</Text>}<ControllerBanner view={alertView!} disabled={disabled} onRestart={()=>run('restart-controller',{acknowledged:true,pendingCount:view.controller.pendingCount})} onBind={()=>openRoom('@controller-bind')}/></View>:<Text style={p.strong}>{data.title}</Text>}<Text style={p.faint}>{data.active?'记录于':'恢复于'} {cardRecordedTime(data.occurredAt)}</Text>{actions.error?<View style={[p.row,{alignItems:'flex-start'}]}><Text style={{color:p.t.danger,flex:1}} testID="room-card-action-error">{reworkErrorText(actions.error)}</Text><Text onPress={actions.dismissError} accessibilityRole="button" accessibilityLabel="关闭提示" testID="room-card-action-error-close" style={[p.small,{paddingHorizontal:6}]}>×</Text></View>:null}{verified.stale?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()}/>:null}</View>;
 const mine=(actions.requests??[]).filter(r=>{const pl=r.payload as Record<string,unknown>;if(r.action==='approve'||r.action==='reject')return !!data.rows?.some(row=>row.id===pl.pendingId);if(r.action==='approve-batch')return pl.batchId===data.batchId;if(r.action==='delivery-review'||r.action==='delivery-rework'||r.action==='rework')return pl.line===data.lineId&&(r.action==='rework'||pl.round===data.round);if(r.action==='task')return pl.task===data.taskId;return false;});
 const requestStatus=mine.length?<Text style={[p.small,{color:p.t.warn}]} testID="room-card-unconfirmed">{mine.every(r=>r.phase==='sending')?'发送中…':mine.find(r=>r.phase==='unconfirmed')?.error??'结果未确认'} · 自动核对中</Text>:null;
 // 0.15 任务台: one line per task event that needs no action from the host.
 if(data.type==='task-line')return <View testID={'task-line-'+(data.taskId??'')} style={[p.row,{gap:10,paddingVertical:4}]}><View style={{flex:1,height:1,backgroundColor:p.t.hairline}}/><Text style={p.faint}>{cardRecordedTime(data.occurredAt)} · {data.title}</Text><View style={{flex:1,height:1,backgroundColor:p.t.hairline}}/></View>;
 if(data.type==='task-done'){
  const tid=data.taskId??'',stages=data.stages??[];
  return <Card statusColor={statusColor(p.t,'done')} testID={`task-done-${tid}`}><CardSection compact={props.layout.compact}>
   <CardHead icon="Check" tone="ok" title={data.title} sub={`${stages.length} 个阶段${data.startedAt?` · ${cardRecordedTime(data.startedAt)} 开始`:''}${data.totalMs!==undefined?` · 用时 ${fmtSpan(data.totalMs)}`:''}`}/>
   <View style={[p.row,{gap:6,flexWrap:'wrap'}]}>{stages.map(s=><View key={s.id} testID={`task-done-stage-${s.id}`}><Pill label={s.entered?`${s.name} ${fmtSpan(s.spentMs)}`:`${s.name} · 未做`} tone={s.entered?'active':'plain'}/></View>)}</View>
  </CardSection></Card>;
 }
 if(data.type==='plan'||data.type==='stage')return <View testID={'room-card-'+data.type} style={{paddingVertical:6,gap:5,borderTopWidth:1,borderBottomWidth:1,borderColor:p.t.border}}><View style={p.row}><Icon name={data.type==='plan'?'ListChecks':'Check'} size={15} color={p.t.muted}/><Text style={[p.small,{flex:1,fontWeight:'600'}]}>{data.title}</Text><BusinessGate disabled={disabled}>{requestStatus}<Button label="在任务台里看" kind="ghost" size="sm" onPress={openPanel}/></BusinessGate></View>{data.text?<View style={[p.row,{flexWrap:'wrap',gap:5}]}>{data.text.split('\n').map((text,i)=><Pill key={i} label={text} tone="plain"/>)}</View>:null}   {data.warning?<Text style={[p.small,{color:p.t.warn}]}>{data.warning}</Text>:null}


  {view?.health.text==='房间只读'?<Text style={[p.small,{color:p.t.warn}]}>{readOnlyExplanation(view.health.error)}</Text>:null}{verified.stale?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()}/>:null}</View>;
 const notices=<>{data.warning?<Text style={[p.small,{color:p.t.warn}]}>{data.warning}</Text>:null}
  {view?.health.text==='房间只读'?<Text style={[p.small,{color:p.t.warn}]}>{readOnlyExplanation(view.health.error)}</Text>:null}
  {verified.stale?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()}/>:null}
  {view?.paused?<Text style={[p.small,{color:p.t.warn}]}>房间已暂停</Text>:null}
  {actions.error?<View style={[p.row,{alignItems:'flex-start'}]}><Text style={{color:p.t.danger,flex:1}} testID="room-card-action-error">{reworkErrorText(actions.error)}</Text><Text onPress={actions.dismissError} accessibilityRole="button" accessibilityLabel="关闭提示" testID="room-card-action-error-close" style={[p.small,{paddingHorizontal:6}]}>×</Text></View>:null}
  {actions.message?<Text style={p.small}>{actions.message}</Text>:null}</>;
 // 0.15: 「T3 · 第 2 阶段」 before the status words; nested in the subtitle's Text.
 const stageTag=data.stageLabel?<Text testID={`stage-tag-${data.lineId??''}-${data.round??''}`}><Text style={{color:p.t.fg2,backgroundColor:p.t.surface2}}>{` ${data.stageLabel} `}</Text>{' '}</Text>:null;
 const sheets=<>
  {/* acceptance M2: delivery-rework is only valid while 开终验 is (all checks passed); otherwise the
   ordinary rework, like the panel's 接着做. */}
  <Sheet nativeModal open={rework} title="返工" onClose={()=>setRework(false)}>{safe(<View style={{gap:12}}><Field value={reworkReason} onChangeText={setReworkReason} placeholder="一次写清返工理由" multiline/>{view?<RoundChoice view={view} lineId={data.lineId??null} tier={tier} model={model} onTier={setTier} onModel={setModel} session={session} onSession={setSession}/>:null}{actions.error?<Text style={[p.small,{color:p.t.danger}]} testID="round-choice-error">{reworkErrorText(actions.error)}</Text>:null}<Button label="派出返工" disabled={!reworkReason.trim()||view?.paused} onPress={()=>void run(deliveryRework?'delivery-rework':'rework',deliveryRework?{line:data.lineId,round:data.round,reason:reworkReason,tier,model,'new-session':!!view&&reworkNewSession(view,data.lineId??null,session)}:{line:data.lineId,note:reworkReason,tier,model,'new-session':!!view&&reworkNewSession(view,data.lineId??null,session),brief:line?.current?.brief}).then(ok=>{if(ok)setRework(false);})}/></View>)}</Sheet>
  <Sheet open={full} title={data.title+' · 回报全文'} onClose={()=>setFull(false)} narrow={false}>{safe(<Markdownish text={round?.report??'尚未取得账本中的完整回报，请在任务台核对。'}/>)}</Sheet>
  <Sheet nativeModal open={!!reject} title={reject?.length===1?"不派这一条":"整批不派"} onClose={()=>setReject(null)}>{safe((()=>{const alive=reject?.filter(id=>livePending.has(id))??[];return alive.length?<View style={{gap:12}}><Field value={reason} onChangeText={setReason} placeholder="给总控一句理由（可不填）"/><Button label="不派" kind="danger" onPress={()=>void (async()=>{const remaining=await rejectBatch(alive,view?.baseSeq??0,(pendingId,seq)=>run('reject',{pendingId,reason},seq),actions.lastSeq);setReject(remaining.length?remaining:null);})()}/></View>:reject?<Text style={p.body}>{decidedElsewhereText(view?.decided,reject)}</Text>:null;})())}</Sheet>
  <Sheet open={confirmCancel&&round?.dispatch?.outcome==='in_progress'} title="取消派出" onClose={()=>setConfirmCancel(false)} footer={<><Button label="先留着" kind="ghost" onPress={()=>setConfirmCancel(false)}/><Button label="取消派出" kind="danger" onPress={()=>{setConfirmCancel(false);void run('stop',{line:data.lineId});}}/></>}><Text style={p.body}>停掉 {data.lineId} 这一轮派出；已经建好的工作区保留，这一轮作废。</Text></Sheet>
  <Sheet open={confirmAbandon} title="放弃这一轮" onClose={()=>setConfirmAbandon(false)} footer={<><Button label="先留着" kind="ghost" onPress={()=>setConfirmAbandon(false)}/><Button label="放弃这一轮" kind="danger" onPress={()=>{setConfirmAbandon(false);void run('abandon',{line:data.lineId,note:'主持人放弃这一轮'});}}/></>}><Text style={p.body}>{data.lineId} 这一轮派出的结果不再等待；线还在，可以返工或改派。</Text></Sheet>
 </>;
 if(data.type==='task-proposal'){
  const tid=data.taskId??'',rev=data.revision??1,stages=data.stages??[],live=view?.tasks?.find(t=>t.id===tid);
  // The live view wins over the card's recorded status, so a decision made elsewhere folds the card at once.
  const status=live?(live.revision>rev?'superseded':live.status==='proposed'?'proposed':live.status==='declined'?'declined':live.status==='dropped'&&!live.confirmedAt?'dropped':'confirmed'):data.status;
  if(status!=='proposed'){
   const tag=status==='superseded'?`已被第 ${rev+1} 版替换`:status==='confirmed'?'已确认':status==='declined'?'未建':'已放弃';
   return <CardLine testID={`task-proposal-${tid}-v${rev}`} icon="ListChecks" tone="muted" text={`${live?`${tid} ${live.title}`:data.title} · 第 ${rev} 版 · ${stages.length} 个阶段`} meta={<View testID={`task-proposal-tag-${tid}-v${rev}`}><Pill label={tag} tone="plain"/></View>}/>;
  }
  return <Card statusColor={statusColor(p.t,'pending')} testID={`task-proposal-${tid}-v${rev}`} attn><CardSection compact={props.layout.compact}>
   <CardHead icon="ListChecks" tone="warn" title={live?`${tid} ${live.title}`:data.title} sub={`新任务 · ${stages.length} 个阶段${rev>1?` · 第 ${rev} 版`:''} · 待你确认`} right={props.layout.compact?undefined:<Text style={[p.faint,{fontVariant:['tabular-nums']}]}>{cardRecordedTime(data.occurredAt)}</Text>}/>
   <View style={{paddingVertical:4,paddingHorizontal:10,borderRadius:8,backgroundColor:p.t.surface2}}>{stages.map((s,i)=><View key={s.id} style={[p.row,{gap:10,minHeight:32}]}><View style={{width:20,height:20,borderRadius:10,alignItems:'center',justifyContent:'center',backgroundColor:p.t.bg}}><Text style={[p.faint,{fontVariant:['tabular-nums']}]}>{i+1}</Text></View><Text style={[p.body,{flex:1}]}>{s.name}</Text></View>)}</View>
   {data.text?<Text style={[p.small,{color:p.t.fg2}]}>总控说：{data.text}</Text>:null}
   {notices}
  </CardSection>
   <CardFoot attn><BusinessGate disabled={disabled}>{requestStatus}<Button label="开始" icon="Check" kind="primary" onPress={()=>void run('task',{op:'confirm',task:tid,revision:rev})} testID={`task-start-${tid}`}/></BusinessGate><Text style={p.faint}>要改阶段，直接在对话里说</Text><View style={{flex:1}}/><BusinessGate disabled={disabled}><Button label="不建" kind="ghost" onPress={()=>void run('task',{op:'decline',task:tid})} testID={`task-decline-${tid}`}/></BusinessGate></CardFoot>
   {sheets}</Card>;
 }
 // v4.1 s1/s2: the dispatch card follows the round's dispatch outcome — a stepper while the
 // dispatch is under way, a single「在做什么」line once sent, clear recovery words when it fails.
 if(data.type==='dispatch'&&data.lineId&&round?.dispatch&&pending.length===0){
  const d=round.dispatch;
  const title=line?.title??data.title;
  if(d.outcome==='in_progress')return <DispatchCard lineId={data.lineId} dispatch={d} title={title} sub={<>{stageTag}{`${data.lineId} 派出中 · ${tierSub(round)}`}</>} provider={receipt?.effective.provider??round.config.provider} onCancel={()=>setConfirmCancel(true)} extra={notices} sheets={sheets}/>;
  if(d.outcome==='sent')return <DispatchSentCard tag={stageTag} roomId={data.roomId} lineId={data.lineId} round={round} title={title} provider={receipt?.effective.provider??round.config.provider} tier={line?.tier} done={!!line?.done} onOpen={openPanel} extra={notices} sheets={sheets}/>;
  if(d.outcome==='failed')return <Card testID="room-card-dispatch"><CardSection><CardHead icon="CircleAlert" tone="danger" title={title} sub={<>{stageTag}{`${data.lineId} 派出失败，待处理`}</>}/>{d.steps.find(s=>s.state==='failed')?.detail?<Text style={[p.small,{color:p.t.danger}]}>{d.steps.find(s=>s.state==='failed')!.detail}</Text>:null}<DispatchSteps dispatch={d} now={Date.now()}/>{notices}</CardSection><CardFoot><BusinessGate disabled={disabled}><Button label="返工" kind="primary" onPress={()=>{setReworkReason('');setTier('');setModel('');setSession(null);setRework(true);}}/></BusinessGate><BusinessGate disabled={disabled}><Button label="改派" onPress={()=>{setReworkReason('');setTier('');setModel('');setSession(null);setRework(true);}}/></BusinessGate><BusinessGate disabled={disabled}><Button label="放弃" kind="ghost" onPress={()=>setConfirmAbandon(true)}/></BusinessGate><View style={{flex:1}}/><Button label="在任务台里看" kind="ghost" size="sm" onPress={openPanel}/></CardFoot>{sheets}</Card>;
  if(d.outcome==='unknown')return <Card testID="room-card-dispatch" attn><CardSection><CardHead icon="Send" tone="warn" title={title} sub={<>{stageTag}{`${data.lineId} 派出结果未知 · 不能按已送达看`}</>}/><Text style={p.small}>回执没到。可以按原请求编号核对后重试，或在任务台里看账本。</Text>{notices}</CardSection><CardFoot attn><BusinessGate disabled={disabled}><Button label="核对并重试" kind="primary" onPress={()=>void run('retry-dispatch',{line:data.lineId})}/></BusinessGate><View style={{flex:1}}/><Button label="在任务台里看" kind="ghost" size="sm" onPress={openPanel}/></CardFoot>{sheets}</Card>;
  if(d.outcome==='aborted')return <Card testID="room-card-dispatch"><CardSection><CardHead icon="X" tone="muted" title={title} sub={<>{stageTag}{`${data.lineId} 已中止`}</>}/>{notices}</CardSection><CardFoot><Button label="在任务台里看" kind="ghost" size="sm" onPress={openPanel}/></CardFoot>{sheets}</Card>;
  // pending_approval / rejected have no running round; the approval card below covers them.
 }
 // v4.1 s6 approve(): a compact approval card — what is asked, one line of why, then the decision.
 // The full receipt stays one tap away (派发详情), the way the delivery card keeps it.
 if(data.type==='dispatch'){
  const waitingAll=pending.length>0,rows=data.rows??[];
  const single=rows.length===1?rows[0]:null;
  const live=(id:string)=>pending.some(r=>r.id===id);
  const reasonOf=(id:string)=>view?.pending.find(r=>r.id===id)?.reason??null;
  const rowStatus=(row:typeof rows[number])=>row.status??(row.approved===false?'不派'+(row.reason?'：'+row.reason:''):row.approved===true?'已同意':livePending.has(row.id)?'等你批准':'已处理');
  const rowSub=(row:typeof rows[number])=>[row.tier?row.tier+'档':null,row.modelLabel??null,rowStatus(row)].filter(Boolean).join(' · ');
  // R04: approval and batch rows carry their task stage like the other dispatch cards.
  const rowTag=(row:typeof rows[number])=>row.stageLabel?<Text testID={`stage-tag-row-${row.id}`}><Text style={{color:p.t.fg2,backgroundColor:p.t.surface2}}>{` ${row.stageLabel} `}</Text>{' '}</Text>:null;
  const provider=single?.receipt?.effective.provider??single?.provider;
  return <Card testID="room-card-dispatch" attn={waitingAll}><CardSection compact={props.layout.compact}>
   <CardHead icon="ShieldCheck" tone={waitingAll?'warn':'muted'} title={single?single.title:data.batchId&&!waitingAll?'派活已处理':data.title} sub={single?<>{rowTag(single)}{rowSub(single)}</>:waitingAll?`${pending.length} 条等你批准`:'已记录'} right={single&&provider?<Tile provider={provider} size="sm"/>:undefined}/>
   {single?(reasonOf(single.id)?<Text style={{fontSize:15,lineHeight:22,color:p.t.fg2}} numberOfLines={2}>{reasonOf(single.id)}</Text>:null)
    :rows.map(row=><View key={row.id} style={[p.row,{gap:10,borderTopWidth:1,borderTopColor:p.t.hairline,paddingTop:8}]}>
     <View style={{flex:1,minWidth:0}}><Text style={{fontSize:13,lineHeight:18,fontWeight:'600',color:p.t.fg}} numberOfLines={1}>{row.title}</Text><Text style={p.faint} numberOfLines={1}>{rowTag(row)}{rowSub(row)}</Text></View>
     {live(row.id)?<BusinessGate disabled={disabled}><Button label="批准" size="sm" kind="primary" disabled={view?.paused} hint={view?.paused?'房间已暂停':undefined} onPress={()=>void run('approve',{pendingId:row.id})} testID="card-approve"/><Button label="不派" size="sm" kind="ghost" onPress={()=>{setReason('');setReject([row.id]);}}/></BusinessGate>:null}
    </View>)}
   {detail?<View style={{gap:8}}>{rows.map(row=><View key={row.id} style={{gap:4}}>{single?null:<Text style={[p.small,{color:p.t.fg2}]}>{row.title}</Text>}<RoundReceipt receipt={row.receipt}/></View>)}</View>:null}
   {notices}
  </CardSection>
   <CardFoot attn={waitingAll}><BusinessGate disabled={disabled}>{requestStatus}
    {single&&live(single.id)?<><Button label="批准" kind="primary" disabled={view?.paused} hint={view?.paused?'房间已暂停':undefined} onPress={()=>void run('approve',{pendingId:single.id})} testID="card-approve"/><Button label="不派" onPress={()=>{setReason('');setReject([single.id]);}}/></>:null}
    {!single&&pending.length>1?<Button label="全部派出" disabled={view?.paused} hint={view?.paused?'房间已暂停':undefined} kind="primary" onPress={()=>void run('approve-batch',{batchId:data.batchId})} testID="card-approve-all"/>:null}{!single&&pending.length>1?<Button label="整批不派" kind="ghost" onPress={()=>{setReason('');setReject(pending.map(r=>r.id));}} testID="card-reject-all"/>:null}
   </BusinessGate><View style={{flex:1}}/>{rows.some(r=>r.receipt)?<Button label={detail?'收起详情':'派发详情'} kind="ghost" iconRight={detail?'ChevronDown':'ChevronRight'} onPress={()=>setDetail(!detail)} testID="room-card-detail"/>:null}<Button label="在任务台里看" kind="ghost" onPress={openPanel}/></CardFoot>
   {sheets}</Card>;
 }
 if(data.type==='delivery'){
  const next=canDeliveryNext(line,data.round);
  // r4: an older round's card stops offering 返工 once the line has moved on (done, a newer round,
  // or dispatching/running again) — same rule as the room page's delivery card.
  const superseded=!!line&&(line.done||line.current?.n!==data.round||['dispatching','running','permission'].includes(line.phase));
  const checks=round?.checks??null;
  const passed=checks?checks.filter(c=>c.status==='passed').length:(data.passed??0);
  const total=checks?checks.length:(data.total??0);
  const allPass=passed===total&&total>0;
  const provider=receipt?.actual?.provider??round?.config.provider??receipt?.effective.provider??'host';
  const deliveredAt=cardRecordedTime(data.occurredAt);
  return <Card statusColor={lineColor(p.t,{done:!!line?.done,phase:round?.phase??'delivered'},round)} testID="room-card-delivery" attn={!allPass}><CardSection compact={props.layout.compact}>
   <CardHead icon={allPass?'FileText':'TriangleAlert'} tone={allPass?'info':'warn'} title={line?.title??stripLinePrefix(data.title,data.lineId)} sub={<>{stageTag}{`${data.lineId??''} 交付 · ${deliveredAt}`}</>}
    right={checks?<ChecksBadge checks={checks} testID="room-card-checks"/>:<Pill label={`核对 ${passed}/${total}`} tone={allPass?'active':'attn'}/>}/>
   {data.text?<Markdownish text={data.text} lines={2} color={p.t.fg2}/>:null}
   <MetaRow items={[<View key="m" style={[p.row,{gap:6}]}><Tile provider={provider} size="xs"/><Text style={p.small}>{receipt?.actual?.displayName??round?.config.name??'实际模型未知'}</Text></View>,<Text key="r" style={p.small}>第 {data.round} 轮</Text>,round?.elapsedMs!=null?<Text key="e" style={p.small}>用时 {fmtDuration(round.elapsedMs)}</Text>:null]}/>
   {detail?<DispatchDetail receipt={receipt} workdir={line?.workdir} gitPlanned={round?.gitPlanned} gitEnded={round?.gitEnded}/>:null}
   {notices}
  </CardSection>
   <CardFoot attn={!allPass}><BusinessGate disabled={disabled}>{requestStatus}{next?<><Button label="开终验" kind="primary" disabled={view?.paused} hint={view?.paused?'房间已暂停':undefined} onPress={()=>void run('delivery-review',{line:data.lineId,round:data.round})}/><Button label="返工" disabled={view?.paused} onPress={()=>{setReworkReason('');setTier('');setModel('');setSession(null);setRework(true);}}/></>:superseded?null:<Button label="返工" disabled={view?.paused} onPress={()=>{setReworkReason('');setTier('');setModel('');setSession(null);setRework(true);}}/>}<Button label="回报全文" kind="ghost" onPress={()=>setFull(true)}/></BusinessGate><View style={{flex:1}}/><Button label={detail?'收起详情':'派发详情'} kind="ghost" iconRight={detail?'ChevronDown':'ChevronRight'} onPress={()=>setDetail(!detail)} testID="room-card-detail"/></CardFoot>
   {sheets}</Card>;
 }
 // quiet / summary and any legacy dispatch without round data.
 const tone=data.type==='quiet'&&data.active?'warn':'muted';
 return <Card testID={'room-card-'+data.type} attn={tone==='warn'}><CardSection compact={props.layout.compact}>
  <CardHead icon={data.type==='quiet'?'Clock':data.type==='summary'?'FileText':'Send'} tone={tone} title={data.title} sub={'记录于 '+cardRecordedTime(data.occurredAt)} right={data.type==='quiet'&&data.active?<Pill label="没动静" tone="attn"/>:<Pill label="已记录" tone="plain"/>}/>
  {data.text?<Text style={p.body}>{data.text}</Text>:null}
  {notices}
 </CardSection>
  <CardFoot attn={tone==='warn'}><BusinessGate disabled={disabled}>{requestStatus}</BusinessGate><Button label={data.type==='quiet'?'看看':'在任务台里看'} kind="ghost" size="sm" onPress={openPanel}/></CardFoot>
  {sheets}</Card>;
}

/** v4.1 s1: the live dispatch stepper card — one 1 Hz clock per visible card, while in progress. */
function DispatchCard({lineId,dispatch,title,sub,provider,onCancel,extra,sheets}:{lineId:string;dispatch:NonNullable<ControllerRoundView['dispatch']>;title:string;sub:ReactNode;provider:string|null|undefined;onCancel:()=>void;extra:ReactNode;sheets:ReactNode}){
 const p=usePalette(),now=useSecondTick(true);
 const anchor=dispatch.acceptedAt?Date.parse(dispatch.acceptedAt):null;
 return <Card statusColor={statusColor(p.t,'dispatching')} testID="room-card-dispatch"><CardSection>
  <CardHead icon="Send" tone="accent" title={title} sub={sub}
   right={<View style={[p.row,{gap:8}]}>{anchor!==null&&Number.isFinite(anchor)?<Text style={p.faint} testID="room-card-wait">已等 {fmtWait(anchor,now)}</Text>:null}{provider?<Tile provider={provider} size="sm"/>:null}</View>}/>
  <DispatchSteps dispatch={dispatch} now={now}/>
  {extra}
 </CardSection>
  <CardFoot><Text style={[p.faint,{flex:1}]}>通常 10 秒左右。关掉页面不影响派出，回来会接着显示。</Text><Button label="取消派出" kind="ghost" size="sm" onPress={onCancel} testID="room-card-cancel"/></CardFoot>
  {sheets}</Card>;
}

/** v4.1 s2 in the timeline: after sent the stepper folds into one「在做什么」line. */
function DispatchSentCard({tag,roomId,lineId,round,title,provider,tier,done,onOpen,extra,sheets}:{tag?:ReactNode;roomId:string;lineId:string;round:ControllerRoundView;title:string;provider:string|null|undefined;tier:string|undefined;done?:boolean;onOpen:()=>void;extra:ReactNode;sheets:ReactNode}){
 const p=usePalette();
 // The card follows the round after sending: only a running round counts time and reads as「运行中」;
 // once delivered/checked/stopped it shows that phase and the total the server recorded.
 const running=round.phase==='running'||round.phase==='permission';
 const elapsed=useLiveElapsed(round.elapsedMs,running,`${roomId}|${lineId}|${round.n}`);
 const tone=lineColor(p.t,{done:!!done,phase:round.phase},round);
 // 0.14.1: after the round is checked the delivery card below says the rest. Phones keep the
 // title readable: the send icon already says 已送出 and the delivery card carries 用时.
 if(dispatchSettled(round))return <CardLine statusColor={tone} testID="room-card-dispatch-settled" icon="Send" tone="muted" text={p.narrow?`${lineId} · ${title}`:`${lineId} 已送出 · ${title}`}
  meta={<Text style={[p.faint,{fontVariant:['tabular-nums']}]}>{tag}{done?'完成':round.label}{p.narrow?'':` · 用时 ${fmtDuration(elapsed)}`}</Text>}
  action={<Button label="在任务台里看" kind="ghost" size="sm" onPress={onOpen}/>}>{extra}{sheets}</CardLine>;
 return <Card statusColor={tone} testID="room-card-dispatch"><CardSection>
  <CardHead icon="Send" tone="accent" title={title} sub={<>{tag}{`${lineId} 已送出 · ${tierSub(round)}`}</>}
   right={provider?<Tile provider={provider} size="sm"/>:null}/>
  {round.action?<Text style={[p.small,{color:p.t.fg2}]} numberOfLines={2}>{running?'在做：':''}{actionText(round.action)}</Text>:null}
  <MetaRow items={[<Text key="s" style={[p.faint,{color:tone,fontWeight:'600'}]}>{round.label}</Text>,round.elapsedMs>0||running?<Text key="t" style={[p.faint,{fontVariant:['tabular-nums']}]}>{running?'已运行':'用时'} {fmtDuration(elapsed)}</Text>:null,running&&round.actionAt?<Text key="a" style={p.faint}>最后动作 {agoText(round.actionAt)}</Text>:null]}/>
  {extra}
 </CardSection>
  <CardFoot><View style={{flex:1}}/><Button label="在任务台里看" kind="ghost" size="sm" onPress={onOpen}/></CardFoot>
  {sheets}</Card>;
}

/** Card titles are the line's task name; older cards stored「L1 · 名字」. */
function stripLinePrefix(title:string,lineId:string|undefined):string{return lineId&&title.startsWith(lineId+' · ')?title.slice(lineId.length+3):title;}

/** 「照做档」, or「照做档（复杂档改派）」when a rule remapped the requested tier. */
function tierSub(round:ControllerRoundView):string{const eff=round.config.alias??round.requestedTier??round.config.name,asked=round.requestedTier;return asked&&asked!==eff?`${eff}档（${asked}档改派）`:`${eff}档`;}

function agoText(iso:string):string{const s=Math.max(0,Math.floor((Date.now()-Date.parse(iso))/1000));return s<10?'刚刚':s<60?s+' 秒前':s<3600?Math.floor(s/60)+' 分钟前':Math.floor(s/3600)+' 小时前';}
