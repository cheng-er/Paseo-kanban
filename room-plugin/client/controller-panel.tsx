import {advanceControllerView} from '../shared/core/controller-view.ts';
import {attentionRows} from './attention-rows.tsx';
import {ResultPreview} from './result-preview.tsx';
import {useReadSeq} from './read-watermark.ts';
import {useCachePartition,resourceKey} from './cache-scope.tsx';
import {useCachedUi,useScrollAnchor} from './cached-ui.ts';
import {rejectBatch} from '../shared/core/reject-batch.ts';
import {RoundChoice} from './round-choice.tsx';
import {reworkNewSession,reworkErrorText,type ReworkSession} from '../shared/core/rework-session.ts';
import {RoundReceipt} from './round-receipt.tsx';
import {DispatchHistory} from './dispatch-history.tsx';
import {RequestStatus} from './request-status.tsx';
import {ControllerBanner} from './controller-banner.tsx';
import {useRpc} from './rpc.ts';
import {providerDisplayName} from '../shared/core/provider-policy.ts';
import type {PluginAgentPanelProps} from '@getpaseo/plugin/client';

import {Icon,ScrollView} from '@getpaseo/plugin/client/react-native';
import {useQuery} from '@tanstack/react-query';
import {useEffect,useRef,useState} from 'react';
import {Pressable,Text,View,useWindowDimensions} from 'react-native';
import {controllerPanelRpc} from '../shared/contracts.ts';
import type {AttentionItem} from '../shared/core/controller-attention.ts';
import type {ControllerLineView,ControllerView} from '../shared/core/controller-view.ts';
import {linePresentation,queuedReportCount,readOnlyExplanation,decidedElsewhereText,menuSendingText,canStopLine,FINISH_TEXT,finishArchiveNote} from '../shared/core/controller-presentation.ts';
import {firstSeen,roundClockKey} from '../shared/core/live-clock.ts';
import {panelProgress,visibleStageGroups,stageCompletion} from '../shared/core/panel-progress.ts';
import {ConnectionBanner} from './connection-banner.tsx';
import {useCatalog} from './api.ts';
import {useControllerActions,useControllerOptions} from './controller-api.ts';
import {ControllerRulesPage} from './controller-rules.tsx';
import {BusinessGate,Button,Check,Field,Markdownish,MenuButton,PaletteProvider,PopoverHost,Sheet,Tile,fmtDuration,usePalette} from './ui.tsx';
import {useVerifiedRoom} from './verified-room.ts';
import {observePanelLine,clearPanelLine} from './panel-target.ts';
import {useBackClose} from './back.ts';
import {checkUiName} from '../shared/core/check-names.ts';
import {useSecondTick} from './tick.ts';
import {DispatchSteps} from './dispatch-steps.tsx';
import {actionText,fmtWait} from '../shared/core/dispatch-ui.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';
import {TaskWorkspace} from './task-workspace.tsx';

export function ControllerPanel(props:PluginAgentPanelProps){
 const call=useRpc(controllerPanelRpc),partition=useCachePartition(),bindingKey=JSON.stringify(['binding',props.workspaceId,props.agentId]),cached=partition.panelUi[bindingKey];
 const binding=useQuery({queryKey:[...resourceKey(partition,'binding'),props.workspaceId,props.agentId],initialData:cached?.data,initialDataUpdatedAt:cached?.updatedAt,refetchOnMount:'always',refetchOnWindowFocus:false,refetchOnReconnect:false,retryDelay:500,queryFn:async()=>{const r=await call({agentId:props.agentId,workspaceId:props.workspaceId});if(r.error)throw Error(r.error);if(r.context.agentId!==props.agentId||r.context.workspaceId!==props.workspaceId)throw Error('核对目标已变化');const metadata={...r,view:null};partition.panelUi[bindingKey]={data:metadata,updatedAt:Date.now()};return metadata;},refetchInterval:q=>q.state.data?.binding?60000:2000,retry:1});
 const roomId=typeof binding.data?.binding?.roomId==='string'?binding.data.binding.roomId:null;
 const verified=useVerifiedRoom(props.host.id,roomId),view=verified.view;
 const belongs=!!view&&(view.controller.agentId===props.agentId||view.lines.some(l=>l.rounds.some(r=>r.agentId===props.agentId)));
 // 0.19 perf: a successful binding stays valid until the room disproves it or the safety refresh.
 useEffect(()=>{if(roomId&&(verified.error||view&&(!belongs||view.closed)))void binding.refetch();},[roomId,verified.error,view,belongs]);
 return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost><View style={{flex:1,backgroundColor:props.theme.colors.surface0}}>
  {view&&belongs?<PanelBody {...props} view={view} verified={verified}/>:<View style={{padding:16,gap:12}}><Button business={false} label="回到对话" icon="ArrowLeft" onPress={()=>props.navigation?.openAgent({agentId:props.agentId})}/><Text style={{color:props.theme.colors.foreground}}>{binding.error?String(binding.error):roomId?'和后台断开了，正在重连…':'此会话尚未接入任务台'}</Text><Button business={false} label="重试" onPress={()=>{void binding.refetch();void verified.refresh();}}/></View>}
 </View></PopoverHost></PaletteProvider>;
}

function PanelBody({view,verified,...props}:PluginAgentPanelProps&{view:ControllerView;verified:ReturnType<typeof useVerifiedRoom>}){
 return view.tasks?<TaskWorkspace view={view} verified={verified} hostId={props.host.id} mode="panel" navigation={props.navigation} onReturn={()=>props.navigation?.openAgent({agentId:props.agentId})}/>:<LegacyPanelBody {...props} view={view} verified={verified}/>;
}
function LegacyPanelBody({view,verified,...props}:PluginAgentPanelProps&{view:ControllerView;verified:ReturnType<typeof useVerifiedRoom>}){
 // v4.1: one shared 1 Hz clock for the whole panel — running rows show their seconds, dispatching
 // rows count their wait. It pauses while the page is hidden and never issues requests.
 const now=useSecondTick(!!view.controllerBanner||view.lines.some(l=>!l.done&&!l.current?.aborted&&['running','permission','dispatching','canceled'].includes(l.phase)));
  view=advanceControllerView(view,now);
 const dimensions=useWindowDimensions();
 const uiState=<T,>(field:string,initial:T)=>useCachedUi(view.roomId,'panel',field,initial),anchor=useScrollAnchor(view.roomId,'panel','lines');
 const read=useReadSeq(view.roomId,anchor.onItemLayout);
  const p=usePalette(),actions=useControllerActions(view.roomId,view.baseSeq),catalog=useCatalog(),options=useControllerOptions();
 const [folded,setFolded]=uiState<Record<string,boolean>>('folded',{}),[detail,setDetail]=uiState<string|null>('detail',null),[rules,setRules]=uiState('rules',false),[history,setHistory]=uiState('history',false);
 const [reject,setReject]=uiState<string[]|null>('reject',null),[reason,setReason]=uiState('reason',''),[rework,setRework]=uiState<string|null>('rework',null),[note,setNote]=uiState('note',''),[nextTier,setNextTier]=uiState('nextTier',''),[nextModel,setNextModel]=uiState('nextModel',''),[restartChoice,setRestartChoice]=uiState('restartChoice',false),[reworkSession,setReworkSession]=uiState<ReworkSession>('reworkSession',null),[bind,setBind]=uiState('bind',false),[chosen,setChosen]=uiState('chosen',''),[confirm,setConfirm]=uiState<'finish'|'send-now'|'stop'|null>('confirm',null);
 const [stopLine,setStopLine]=uiState<string|null>('stopLine',null),[stopping,setStopping]=useState(false),[finishArchive,setFinishArchive]=uiState('finishArchive',false);
 const [approvePeek,setApprovePeek]=uiState<{ids:string[];batchId?:string}|null>('approvePeek',null),[noticePick,setNoticePick]=uiState<string|null>('noticePick',null);
 const groups=visibleStageGroups(view),progress=panelProgress(view),plan=view.executionPlan,line=view.lines.find(l=>l.id===detail);
 const [reportLine,setReportLine]=uiState<string|null>('reportLine',null),[briefLine,setBriefLine]=uiState<string|null>('briefLine',null);
 const report=view.lines.find(l=>l.id===reportLine),brief=view.lines.find(l=>l.id===briefLine);
 useEffect(()=>{if(!detail)return;const group=groups.find(g=>g.lines.some(l=>l.id===detail));if(group&&(folded[group.id]??group.collapsed))setFolded(old=>({...old,[group.id]:false}));},[detail,plan?.revision]);
  const previousStage=useRef({roomId:view.roomId,active:plan?.active});
  useEffect(()=>{if(previousStage.current.roomId===view.roomId&&previousStage.current.active!==plan?.active){setFolded({});setDetail(null);}previousStage.current={roomId:view.roomId,active:plan?.active};},[view.roomId,plan?.active]);
 useEffect(()=>observePanelLine(props.host.id,view.roomId,target=>{if(target==='@controller-bind'){setBind(true);clearPanelLine(props.host.id,view.roomId);}else setDetail(target);}),[props.host.id,view.roomId]);
 anchor.retainItems(groups.filter(g=>!(folded[g.id]??g.collapsed)).flatMap(g=>g.lines.map(l=>l.id)));
 read.retain(groups.filter(g=>!(folded[g.id]??g.collapsed)).flatMap(g=>g.lines.map(l=>({id:l.id,seq:l.lastChangedSeq??0}))));
 const disabled=verified.stale||!view.health.ready||view.closed;
 // F2-m4: an in-flight request locks only its own action, not the menus.
 const menuLocked=verified.stale||!view.health.ready||view.closed;
 const livePending=new Set(view.pending.map(r=>r.id));
 const run=async(action:Parameters<typeof actions.run>[0],payload:Record<string,unknown>,base=view?.baseSeq??0)=>{if(!actions.isWritable()||!verified.isFresh()||!view.health.ready||view.closed&&action!=='archive-retry')return false;const ok=await actions.run(action,payload,base);void verified.refresh();return ok;};
 const dismissDetail=()=>{clearPanelLine(props.host.id,view.roomId);setDetail(null);};
 useBackClose(!!detail,dismissDetail);
 const returnConversation=()=>{dismissDetail();props.navigation?.openAgent({agentId:props.agentId});};
 const openAgent=(agentId:string|null|undefined)=>{if(verified.isFresh()&&agentId){dismissDetail();props.navigation?.openAgent({agentId});}};
 const box={padding:12,gap:8,borderRadius:10,borderWidth:1,borderColor:p.t.border,backgroundColor:p.t.bg};
 // v4.1 s6: the 6px stage bar — one segment per stage; the active stage fills by its done fraction.
 const stageFrac=(n:number|null)=>{const g=groups.find(g=>g.number===n);if(!g||!g.lines.length)return 0;return g.lines.filter(l=>l.done).length/g.lines.length;};
 // v4.1 s2: status-word colors — accent only for「运行中」, warn for「等你」, muted everywhere else.
 const statusWordColor=(l:ControllerLineView,status:ReturnType<typeof linePresentation>)=>status.aborted||status.completed?p.t.muted:l.phase==='dispatching'?p.t.faint:status.tone==='running'?p.t.accent:status.tone==='attention'?p.t.warn:['delivered','checking','queued'].includes(l.phase)?p.t.info:p.t.muted;
 const fmtMs=(ms:number)=>fmtWait(now-ms,now);
 /** v4.1 s6「等你」rows: white list, warn icon square, one button each. */
 const waitRowsFor=(item:AttentionItem)=>attentionRows(view,item,p,{run,openRoom:()=>{},openAgent,approvePeek:ids=>setApprovePeek({ids}),notice:id=>setNoticePick(id??null),detail:id=>setDetail(id??null)});
 /** v4.1 .psec: 13px semibold title with a faint count. */
 function sectionHead(title:string,count:number,testID:string){
  return <View style={[p.row,{gap:6,paddingHorizontal:4,paddingTop:2}]} testID={testID}><Text style={{fontSize:13,lineHeight:18,fontWeight:'600',color:p.t.fg2}}>{title}</Text><Text style={{fontSize:13,lineHeight:18,fontWeight:'500',color:p.t.faint}}>{count}</Text></View>;
 }
 function lineCard(l:ControllerLineView,groupId:string){
  const r=l.current,status=linePresentation(l),expanded=detail===l.id;
  const unread=(l.lastChangedSeq??0)>read.seqOf(l.id);
  const ring=l.phase==='dispatching'&&!status.aborted&&!status.completed;
  const dot=status.aborted?p.t.muted:status.completed?p.t.ok:status.tone==='running'?p.t.accent:status.tone==='attention'?p.t.warn:p.t.info;
  // The current round's clock, counted from the value's first sighting on this device (shared with
  // the timeline card; re-polling the same value or remounting never rewinds it).
  const word=status.label+(l.phase==='running'&&r?` ${fmtMs(r.elapsedMs+(r.clock?0:Math.max(0,now-firstSeen(roundClockKey(view.roomId,l.id,r.n,r.elapsedMs)))))}`:'');
  const stop=canStopLine(l)?{label:'停止',onPress:()=>{dismissDetail();setStopLine(l.id);setConfirm('stop');}}:null;
  const open=r?.agentId?{label:'打开会话',onPress:()=>openAgent(r?.agentId)}:null;
  const checks=r?.checks?.length?`核对 ${r.checks.filter(c=>c.status==='passed').length}/${r.checks.length}`:null;
  const waitAnchor=r?.dispatch?.acceptedAt?Date.parse(r.dispatch.acceptedAt):null;
  return <View key={l.id} onLayout={event=>{const {y,height}=event.nativeEvent.layout;read.row(l.id,groupId,y,height,l.lastChangedSeq??0);}} testID={'panel-line-'+l.id}>
   {/* v4.1 .ln: a 40px row; only the selected row itself is tinted, the expanded body sits on the panel. */}
   <View style={[p.row,{gap:0,borderRadius:8,backgroundColor:expanded?p.t.surface2:undefined}]}>
    <Pressable accessibilityRole="button" accessibilityLabel={l.id+' '+l.title+' · '+status.label+' · 查看详情'} accessibilityState={{expanded}} onPress={()=>{read.mark(l.id,l.lastChangedSeq??0);expanded?dismissDetail():setDetail(l.id);}} style={{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:10,paddingHorizontal:8,height:40}}>
     {ring?<View testID={'status-dot-'+l.id} style={{width:8,height:8,borderRadius:4,borderWidth:1.5,borderColor:p.t.faint}}/>:<View testID={'status-dot-'+l.id} style={{width:8,height:8,borderRadius:4,backgroundColor:dot}}/>}
     <Text style={[p.faint,{width:18}]}>{l.id}</Text>
     <Text style={{flex:1,minWidth:0,fontSize:15,lineHeight:22,color:status.completed?p.t.muted:p.t.fg}} numberOfLines={1}>{l.title}</Text>
     {/* v4.1 s3: the unread mark rides on the provider tile, not the title. */}
     <Text style={{fontSize:13,lineHeight:18,flexShrink:0,color:statusWordColor(l,status),fontVariant:['tabular-nums']}} numberOfLines={1} testID={'status-word-'+l.id}>{word}</Text>
     {r?<View><Tile provider={r.config.provider} size="s" testID={'tile-'+l.id}/>{unread?<View testID={'unread-'+l.id} accessibilityLabel={l.title+' · 有新变化'} style={{position:'absolute',top:-3,right:-3,width:8,height:8,borderRadius:4,backgroundColor:p.t.info,borderWidth:2,borderColor:p.t.bg}}/>:null}</View>:unread?<View testID={'unread-'+l.id} style={{width:8,height:8,borderRadius:4,backgroundColor:p.t.info}}/>:null}
    </Pressable>
   </View>
   {/* v4.1 s2: the expanded body answers「在做什么」, left-aligned under the title, no own background. */}
   {expanded?<View testID={'panel-line-detail-'+l.id} style={{paddingLeft:44,paddingRight:8,paddingBottom:12,paddingTop:6,gap:6}}>
    {l.phase==='dispatching'&&r?.dispatch?<><Text style={[p.small,{color:p.t.fg}]}>派出中{waitAnchor!==null&&Number.isFinite(waitAnchor)?` · 已等 ${fmtWait(waitAnchor,now)}`:''}</Text><DispatchSteps dispatch={r.dispatch} now={now}/></>
    :l.phase==='running'||l.phase==='permission'?<>
     <Text style={[p.small,{color:p.t.fg2}]} numberOfLines={2}>在做：{r?.action?actionText(r.action):status.label}</Text>
     <Text style={p.faint}>{r?.actionAt?`最后动作 ${agoShort(r.actionAt)}`:'最后动作未知'}</Text>
    </>
    :r?.sent||r?.report?<>
     <Text style={[p.small,{color:p.t.fg2}]} numberOfLines={2}>{r?.report||r?.action||'尚未取得'}</Text>
     <Text style={p.faint}>{checks??'核对未回'}{r?.elapsedMs!=null?` · 用时 ${fmtDuration(r.elapsedMs)}`:''}</Text>
    </>
    :<Text style={[p.small,{color:p.t.fg2}]} numberOfLines={2}>{r?.action||r?.report||status.label}</Text>}
    {r?.injectionRules?.length?<Text style={[p.small,{color:p.t.warn}]}>⚠ 回报里有像指令的文字</Text>:null}
    <View style={[p.row,{gap:6,flexWrap:'wrap',marginTop:2}]}>
     {r?.report||r?.checks?.length?<Button label="回报全文" size="sm" kind="secondary" onPress={()=>{read.mark(l.id,l.lastChangedSeq??0);setReportLine(l.id);}}/>:null}
     {r?.resultPath?<ResultPreview roomId={view.roomId} lineId={l.id} round={r.n} workdir={l.workdir} resultPath={r.resultPath}/>:null}
     {open?<Button business={false} label={open.label} size="sm" kind="secondary" onPress={open.onPress}/>:null}
     {r?.dispatchUnknown?<Button label="用原编号核对并重试" size="sm" kind="secondary" onPress={()=>void run('retry-dispatch',{line:l.id})}/>:null}
     {l.phase==='interrupted'?<><Button label="接着做" size="sm" kind="secondary" onPress={()=>void run('resume',{line:l.id})}/><Button label="重新开始" size="sm" kind="secondary" onPress={()=>{setRework(l.id);setReworkSession(null);setRestartChoice(true);setNextTier('');setNextModel('');setNote('');}}/></>:null}
     {stop&&l.phase==='dispatching'?<Button label="取消派出" size="sm" kind="secondary" onPress={stop.onPress}/>:stop?<Button label={stop.label} size="sm" kind="secondary" onPress={stop.onPress}/>:null}
     <View style={{flex:1}}/>
     <MenuButton icon="Ellipsis" a11yLabel={l.id+' 更多'} items={[{id:'brief',label:'看任务单',onPress:()=>{read.mark(l.id,l.lastChangedSeq??0);setBriefLine(l.id);}},{id:'rework',label:'接着做',disabled:l.done||!['queued','delivered','interrupted','error','stopped'].includes(l.phase),onPress:()=>{setRework(l.id);setReworkSession(null);setNote('');setNextTier('');setNextModel('');setRestartChoice(false);}},{id:'restart',label:'重新开始',disabled:l.done||l.phase!=='interrupted',onPress:()=>{setRework(l.id);setReworkSession(null);setRestartChoice(true);setNextTier('');setNextModel('');setNote('');}},...(!stop?[]:[{id:'stop',label:'停止',disabled:actions.pendingActions.has('stop:'+l.id),danger:true,onPress:stop.onPress}])]}/>
     <Button label="收起" size="sm" kind="ghost" onPress={dismissDetail}/>
    </View>
   </View>:null}
  </View>;
 }
 const dispatchingCount=view.lines.filter(l=>l.phase==='dispatching'&&!l.done&&!l.current?.aborted).length;
 const stats=[{n:progress.counts.running,label:'运行中',color:undefined},{n:dispatchingCount,label:'派出中',color:undefined},{n:Math.max(0,progress.counts.checking-dispatchingCount),label:'等总控',color:undefined},{n:progress.counts.attention,label:'等你',color:p.t.warn},{n:progress.counts.aborted,label:'已中止',color:undefined}].filter(s=>s.n>0);
 return <View style={{flex:1}} testID="controller-panel"><ControllerBanner view={view} disabled={disabled} onBind={()=>setBind(true)} onRestart={()=>run('restart-controller',{acknowledged:true,pendingCount:view.controller.pendingCount})}/>
  <View style={{paddingHorizontal:16,paddingTop:14,paddingBottom:12,gap:10,borderBottomWidth:1,borderColor:p.t.border}}>
   <View style={p.row}>{props.layout.compact?<BusinessGate disabled={false}><Button icon="ArrowLeft" business={false} a11yLabel="回到对话" onPress={returnConversation} testID="panel-back-conversation"/></BusinessGate>:null}<Text style={[p.strong,{flex:1}]} numberOfLines={1} testID="panel-title">{view.shortName}<Text style={{fontWeight:'400',color:p.t.faint}}> · </Text>任务台</Text>{view.paused?<Button label="已暂停" kind="ghost" size="sm" disabled={menuLocked||actions.pendingActions.has('unpause')} onPress={()=>void run('unpause',{})}/>:null}<View style={[p.row,{gap:5}]} testID="panel-freshness"><View style={{width:6,height:6,borderRadius:3,backgroundColor:verified.stale?p.t.warn:p.t.ok}}/><Text style={[p.faint,{color:verified.stale?p.t.warn:p.t.faint}]}>{verified.label}</Text></View><BusinessGate disabled={menuLocked}><MenuButton icon="Ellipsis" a11yLabel="房间更多" items={[{id:'pause',label:view.paused?'恢复':'暂停整个房间',disabled:actions.pendingActions.has('pause')||actions.pendingActions.has('unpause'),onPress:()=>void run(view.paused?'unpause':'pause',{})},{id:'dispatch-records',label:'派活记录',onPress:()=>setHistory(true)},{id:'rules',label:'规则表',onPress:()=>setRules(true)},{id:'bind',label:'换总控',onPress:()=>setBind(true)},{id:'finish',label:'结束任务台',danger:true,onPress:()=>{setFinishArchive(false);setConfirm('finish');}},{id:'version',label:'插件版本 '+PLUGIN_VERSION,disabled:true,onPress:()=>{}}]}/></BusinessGate></View>
   <>{/* v4.1 s6: 6px bar, one segment per stage; the active stage fills by its done fraction. */}
   {plan?<View style={{flexDirection:'row',gap:4,height:6}} testID="stage-bar">{plan.definition.stages.map((stage,i)=>{const n=i+1,done=plan.completed.includes(n),active=plan.active===n,frac=active?stageFrac(n):0;return <View key={stage.id} testID={'stage-seg-'+n} accessibilityLabel={stage.title} style={{flex:1,borderRadius:3,overflow:'hidden',backgroundColor:done?p.t.ok:p.t.surface2}}>{active&&frac>0?<View testID={'stage-seg-'+n+'-fill'} style={{position:'absolute',left:0,top:0,bottom:0,width:`${Math.round(frac*100)}%` as `${number}%`,backgroundColor:p.t.accent}}/>:null}</View>;})}</View>:null}
   {plan?<Text style={[p.small,{color:p.t.fg2}]} testID="stage-line">阶段 {plan.active??0}/{plan.definition.stages.length}{plan.active?` · ${plan.definition.stages[plan.active-1]?.title??''}`:''}</Text>:<Text style={[p.small,{color:p.t.fg2}]} testID="stage-line">未登记阶段</Text>}
   {/* v4.1 s6: one row of bold numbers;「等你」stays warn-colored. */}
   <View style={[p.row,{gap:14,flexWrap:'wrap'}]} testID="progress-summary">{stats.length?stats.map(s=><View key={s.label} style={[p.row,{gap:4}]}><Text style={[p.small,{fontWeight:'600',color:s.color??p.t.fg}]}>{s.n}</Text><Text style={p.small}>{s.label}</Text></View>):<Text style={p.small}>还没派出任务线</Text>}</View></>
   <RequestStatus actions={actions} canRetry={()=>verified.isFresh()&&view.health.ready&&!view.closed}/>

   {view.archives?.filter(a=>['failed','unknown','deferred'].includes(a.status)).map(a=><View key={a.id} style={box}><Text style={{color:p.t.fg}}>归档待处理 · {a.lineId??'总控'}：{a.reason}</Text><Button label="重试归档" disabled={verified.stale||!view.health.ready||actions.pending} onPress={()=>void run('archive-retry',{archiveId:a.id})}/></View>)}
   {verified.stale||verified.error?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()} testID="panel-retry"/>:null}
  </View>
  <BusinessGate disabled={disabled}><ScrollView ref={anchor.ref} {...anchor.props} onLayout={event=>{anchor.props.onLayout(event);read.onLayout(event);}} onScroll={event=>{anchor.props.onScroll(event);read.onScroll(event);}} contentContainerStyle={{padding:12,gap:12,paddingBottom:props.layout.compact?28:12}}>
   {view.paused?<Text style={[p.small,{color:p.t.warn}]}>房间已暂停；正在跑的线继续，回报保留排队。</Text>:null}
    {view.health.error||!view.health.ready?<Text style={[p.small,{color:p.t.warn}]}>{view.health.text==='房间只读'?readOnlyExplanation(view.health.error):view.health.error??view.health.text}</Text>:null}
   {menuSendingText(actions.pendingActions)?<Text style={[p.small,{color:p.t.muted}]} testID="panel-menu-sending">{menuSendingText(actions.pendingActions)}</Text>:null}
   {actions.error&&!actions.unconfirmed?<View style={[p.row,{alignItems:'flex-start'}]}><Text style={[p.small,{color:p.t.danger,flex:1}]} testID="panel-action-error">{reworkErrorText(actions.error)}</Text><Text onPress={actions.dismissError} accessibilityRole="button" accessibilityLabel="关闭提示" testID="panel-action-error-close" style={[p.small,{paddingHorizontal:6}]}>×</Text></View>:null}{actions.message?<Text style={p.small}>{actions.message}</Text>:null}
   {queuedReportCount(view.notices)?<View style={[box,p.row,{backgroundColor:p.t.infoSoft,borderColor:p.t.infoLine}]}><Text style={[p.small,{flex:1,color:p.t.info}]}>{queuedReportCount(view.notices)} 条回报等总控空下来再送</Text><Button label="现在就送" kind="ghost" onPress={()=>setConfirm('send-now')}/></View>:null}
   {view.stageReady&&plan?.active?<Text style={[p.small,{color:p.t.info}]}>阶段 {plan.active} 的线都完成了 · {plan.active<plan.definition.stages.length?`等总控进入阶段 ${plan.active+1}`:'等总控收尾'}</Text>:null}
   {/* v4.1 s6: the「等你」list — white rows, warn icon squares, one button each. */}
   {view.attention.length?<View style={{gap:6}}>{sectionHead('等你',view.attentionCount,'waiting-head')}<View style={{borderWidth:1,borderColor:p.t.border,borderRadius:10,overflow:'hidden'}}>{view.attention.flatMap(waitRowsFor).map((row,i)=>i?<View key={'sep-'+i} style={{borderTopWidth:1,borderTopColor:p.t.hairline}}>{row}</View>:row)}</View></View>:null}
   <>
   {groups.length?sectionHead('任务线',view.lines.length,'lines-head'):null}
   {groups.map(g=>{const collapsed=folded[g.id]??g.collapsed,total=g.lines.length,doneCount=g.lines.filter(l=>l.done).length,frac=total?doneCount/total:null,current=g.status==='active';
    // v4.1 s1–s5: without a plan the lines stand alone, no group header.
    if(g.id==='unplanned')return <View key={g.id} onLayout={event=>read.group(g.id,event.nativeEvent.layout.y)}>{g.lines.map(l=>lineCard(l,g.id))}</View>;
    return <View key={g.id} onLayout={event=>read.group(g.id,event.nativeEvent.layout.y)}><Pressable accessibilityRole="button" accessibilityLabel={g.title+' · '+stageCompletion(g)} accessibilityState={{expanded:!collapsed}} onPress={()=>setFolded(old=>({...old,[g.id]:!collapsed}))} style={{flexDirection:'row',alignItems:'center',gap:8,height:34,paddingHorizontal:8,borderRadius:8}} testID={'stage-'+g.id}><Icon name={collapsed?'ChevronRight':'ChevronDown'} size={14} color={p.t.muted}/><Text style={{flex:1,minWidth:0,fontSize:13,lineHeight:18,fontWeight:current?'600':'400',color:current?p.t.fg:p.t.muted}} numberOfLines={1}>{g.title}</Text>{/* v4.1 .sg .mini: 36x4 progress */}{frac!==null?<View testID={'stage-mini-'+g.id} style={{width:36,height:4,borderRadius:2,overflow:'hidden',backgroundColor:p.t.surface2}}>{frac>0?<View style={{height:4,width:`${Math.round(frac*100)}%` as `${number}%`,backgroundColor:p.t.ok}}/>:null}</View>:null}<Text style={[p.faint,{fontVariant:['tabular-nums']}]} testID={'stage-meta-'+g.id}>{total?`${doneCount}/${total}`:g.planned.length?`计划 ${g.planned.length} 条`:''}</Text></Pressable>{!collapsed?g.lines.map(l=>lineCard(l,g.id)):null}{!collapsed&&!g.lines.length?<Text style={[p.faint,{paddingLeft:30,paddingBottom:6}]}>{g.status==='active'?'还没派出任务线':g.planned.length?`计划：${g.planned.join('、')}`:'暂无任务线'}</Text>:null}</View>;})}</>
  </ScrollView>
      <Sheet open={!!report} title={report?report.id+' · 回报全文':''} onClose={()=>setReportLine(null)} narrow={false}><Markdownish text={report?.current?.report||report?.current?.action||'尚未取得'}/>{report?.current?.checks?.map(c=><Text key={c.name} style={p.small}>{c.status==='passed'?'✓':c.status==='failed'?'!':'○'} {checkUiName(c.name)} · {c.detail??c.status}</Text>)}</Sheet>
  {/* v4.1 s6: pending rows stay one-button; the sheet carries the receipt, reason and 不派. */}
  <Sheet open={!!approvePeek} title={approvePeek&&approvePeek.ids.length>1?'整批派活确认':'派前确认'} onClose={()=>setApprovePeek(null)} narrow={false}>{(()=>{const peek=approvePeek,requests=view.pending.filter(r=>peek?.ids.includes(r.id));return requests.length?<View style={{gap:12}}>{requests.map(r=><View key={r.id} style={{gap:5}}><Text style={[p.small,{fontWeight:'600',color:p.t.fg}]}>{r.input.title}</Text>{r.reason?<Text style={[p.small,{color:p.t.warn}]}>{r.reason}</Text>:null}<RoundReceipt receipt={r.receipt}/></View>)}<View style={p.row}>{peek&&peek.ids.length>1&&peek.batchId?<Button label="全部派出" kind="primary" testID="approve-all" disabled={view.paused} onPress={()=>void run('approve-batch',{batchId:peek.batchId}).then(ok=>{if(ok)setApprovePeek(null);})}/>:requests.length===1?<Button label="批准" kind="primary" disabled={view.paused} onPress={()=>void run('approve',{pendingId:requests[0].id}).then(ok=>{if(ok)setApprovePeek(null);})}/>:null}<Button label={peek&&peek.ids.length>1?'整批不派':'不派'} kind="ghost" onPress={()=>{setReason('');setReject(peek?.ids??[]);setApprovePeek(null);}}/></View></View>:peek?<Text style={p.body}>{decidedElsewhereText(view.decided,peek.ids)}</Text>:null;})()}</Sheet>
  <Sheet open={!!noticePick} title="送达不明" onClose={()=>setNoticePick(null)}><View style={{gap:12}}><Text style={p.body}>这条回报到底有没有到房间？按你看到的选。</Text><View style={p.row}><Button label="已送到" onPress={()=>void run('notice-decision',{noticeId:noticePick,decision:'delivered'}).then(ok=>{if(ok)setNoticePick(null);})}/><Button business={false} label="重试" kind="ghost" onPress={()=>void run('notice-decision',{noticeId:noticePick,decision:'retry'}).then(ok=>{if(ok)setNoticePick(null);})}/></View></View></Sheet>
   <Sheet open={!!brief} title={brief?brief.id+' · 任务单':''} onClose={()=>setBriefLine(null)} narrow={false}><Text selectable style={p.mono}>{brief?.current?.brief}</Text></Sheet>
<Sheet nativeModal open={!!reject} title={reject?.length===1?"不派这一条":"整批不派"} onClose={()=>setReject(null)}>{(()=>{const alive=reject?.filter(id=>livePending.has(id))??[];return alive.length?<View style={{gap:12}}><Field value={reason} onChangeText={setReason} placeholder="给总控一句理由（可不填）"/><Button label="不派" kind="danger" onPress={()=>void (async()=>{const remaining=await rejectBatch(alive,view?.baseSeq??0,(pendingId,seq)=>run('reject',{pendingId,reason},seq),actions.lastSeq);setReject(remaining.length?remaining:null);})()}/></View>:reject?<Text style={p.body}>{decidedElsewhereText(view.decided,reject)}</Text>:null;})()}</Sheet>
  <Sheet open={!!rework} title={restartChoice?"重新开始":"返工"} onClose={()=>setRework(null)}><View style={{gap:12}}><RoundChoice view={view} lineId={rework} restart={restartChoice} tier={nextTier} model={nextModel} onTier={setNextTier} onModel={setNextModel} session={reworkSession} onSession={setReworkSession}/><Field value={note} onChangeText={setNote} placeholder="下一轮任务" multiline/>{actions.error?<Text style={[p.small,{color:p.t.danger}]} testID="round-choice-error">{reworkErrorText(actions.error)}</Text>:null}<Button label="派出下一轮" disabled={!restartChoice&&!note.trim()||view.paused} onPress={()=>void run(restartChoice?'restart':'rework',{line:rework,note,tier:nextTier,model:nextModel,brief:view.lines.find(l=>l.id===rework)?.current?.brief,...(restartChoice?{}:{'new-session':reworkNewSession(view,rework,reworkSession)})}).then(ok=>{if(ok)setRework(null);})}/></View></Sheet>
  <Sheet open={rules} title="规则表" onClose={()=>setRules(false)} narrow={false} scrollable={false}><View style={{height:Math.max(180,Math.min(720,dimensions.height-150)),flexShrink:1,minHeight:0}}><ControllerRulesPage inSheet view={view} catalog={catalog.data} busy={actions.pending||!view.health.ready} error={actions.error} onDismissError={actions.dismissError} onBack={()=>setRules(false)} onSave={async(next,base,rulesSeq)=>{const refreshed=await verified.refresh();if(refreshed.error)throw Error(refreshed.error);const ok=await actions.run('rules',{rules:next,rulesSeq},base);await verified.refresh();return ok;}}/></View></Sheet>
  <Sheet open={history} title="派活记录" onClose={()=>setHistory(false)} narrow={false}><DispatchHistory view={view}/></Sheet>
  <Sheet open={bind} title="换总控" onClose={()=>setBind(false)}><View style={{gap:12}}><MenuButton label={options.data?.agents.find(a=>a.id===chosen)?.title??'选择会话'} items={(options.data?.agents??[]).map(a=>({id:a.id,label:a.title,sub:a.provider?providerDisplayName(a.provider):undefined,onPress:()=>setChosen(a.id)}))}/><Button label="绑定总控" disabled={!chosen} onPress={()=>void run('bind',{agentId:chosen}).then(ok=>{if(ok)setBind(false);})}/></View></Sheet>
  <Sheet open={!!confirm} title={confirm==='send-now'?'现在就送':confirm==='finish'?'结束任务台':'停止任务线'} onClose={()=>{if(!stopping){setConfirm(null);setStopLine(null);}}}><View style={{gap:12}}><Text style={p.body}>{confirm==='send-now'?`会打断总控，并取消 ${view.controller.pendingCount} 个待批准请求。`:confirm==='finish'?FINISH_TEXT:'取消当前回合，再核对它启动的残留进程。'}</Text>{confirm==='finish'?((view.controller.finishArchive??'ok')==='ok'?<Check on={finishArchive} label="同时归档这个对话" onPress={()=>setFinishArchive(!finishArchive)} testID="finish-archive"/>:finishArchiveNote(view.controller.finishArchive)?<Text style={p.small} testID="finish-archive-note">{finishArchiveNote(view.controller.finishArchive)}</Text>:null):null}{stopping?<Text style={[p.small,{color:p.t.warn}]} testID="stop-progress">正在停止…核对残留进程后自动收起。</Text>:null}{actions.error?<Text style={[p.small,{color:p.t.danger}]}>{actions.error}</Text>:null}<Button label={stopping?'正在停止…':'确认'} disabled={stopping||actions.pending} kind="danger" onPress={()=>{const action=confirm==='finish'?'finish':confirm==='send-now'?'send-now':'stop';if(action==='stop')setStopping(true);void run(action,action==='send-now'?{acknowledged:true,pendingCount:view.controller.pendingCount}:action==='finish'?{archive:finishArchive&&(view.controller.finishArchive??'ok')==='ok'}:{line:stopLine}).then(ok=>{if(ok){setConfirm(null);if(action==='stop'){setDetail(null);setStopLine(null);}}}).finally(()=>setStopping(false));}}/></View></Sheet>
  </BusinessGate>
 </View>;
}

function agoShort(iso:string):string{const s=Math.max(0,Math.floor((Date.now()-Date.parse(iso))/1000));return s<10?'刚刚':s<60?s+' 秒前':s<3600?Math.floor(s/60)+' 分钟前':Math.floor(s/3600)+' 小时前';}
