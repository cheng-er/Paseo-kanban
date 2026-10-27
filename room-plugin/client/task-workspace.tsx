import {advanceControllerView} from '../shared/core/controller-view.ts';
import {StatusChip} from './ui.tsx';
import {lineColor,statusLabel} from './task-colors.ts';
import {useEffect,useRef} from 'react';
import {Pressable,Text,View,useWindowDimensions} from 'react-native';
import {Icon,ScrollView} from '@getpaseo/plugin/client/react-native';
import type {PluginSurfaceProps} from '@getpaseo/plugin/client';
import type {ControllerLineView,ControllerRoundView,ControllerView} from '../shared/core/controller-view.ts';
import {linePresentation,canStopLine,queuedReportCount,FINISH_TEXT,finishArchiveNote,readOnlyExplanation} from '../shared/core/controller-presentation.ts';
import {canDeliveryNext} from '../shared/core/delivery-next.ts';
import {checkUiName} from '../shared/core/check-names.ts';
import {providerDisplayName} from '../shared/core/provider-policy.ts';
import {callerLabel} from '../shared/core/caller-fact.ts';
import {gitFactsLabel} from '../shared/core/git-facts.ts';
import {rejectBatch} from '../shared/core/reject-batch.ts';
import {reworkNewSession,reworkErrorText,type ReworkSession} from '../shared/core/rework-session.ts';
import {decidedElsewhereText} from '../shared/core/decision-feedback.ts';
import {firstSeen,roundClockKey} from '../shared/core/live-clock.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';
import {useVerifiedRoom} from './verified-room.ts';
import {useControllerActions,useControllerOptions} from './controller-api.ts';
import {useCatalog} from './api.ts';
import {useCachedUi} from './cached-ui.ts';
import {observePanelLine,observePageLine} from './panel-target.ts';
import {ActionButton as Button,MotionSheet as Sheet,MotionMenuButton as MenuButton,Collapse,FadeSwap,PresenceList} from './motion-ui.tsx';
import {LayerStack} from './layer-stack.tsx';
import {linePath,parentPath,validLayerPath,type LayerPath} from './layer-path.ts';
import {TaskBoard,TaskDetail,TaskStatsLine} from './task-board.tsx';
import {attentionRows} from './attention-rows.tsx';
import {BusinessGate,Check,Tile,Field,Markdownish,TaskBoardStyleScope,fmtDuration,ago,usePalette} from './ui.tsx';
import {RequestStatus} from './request-status.tsx';
import {ConnectionBanner} from './connection-banner.tsx';
import {ControllerBanner} from './controller-banner.tsx';
import {ControllerRulesPage} from './controller-rules.tsx';
import {DispatchHistory} from './dispatch-history.tsx';
import {RoundChoice} from './round-choice.tsx';
import {RoundReceipt} from './round-receipt.tsx';
import {ResultPreview} from './result-preview.tsx';
import {DispatchSteps} from './dispatch-steps.tsx';
import {useSecondTick} from './tick.ts';

type Props={view:ControllerView;hostId:string;mode:'panel'|'standalone';navigation:PluginSurfaceProps['navigation'];onReturn?:()=>void;onBack?:()=>void;narrow?:boolean;verified?:ReturnType<typeof useVerifiedRoom>};
type Confirm={action:'stop'|'kill'|'send-now'|'finish'|'abandon'|'confirm-processes-clear';payload:Record<string,unknown>;text:string};

// 0.17.0: both task-board entry points own the same navigation, actions and overlay tree.
export function TaskWorkspace(props:Props){
 const previousRoom=useRef(props.view.roomId),resetPath=previousRoom.current!==props.view.roomId;
 useEffect(()=>{previousRoom.current=props.view.roomId;},[props.view.roomId]);
 return <TaskBoardStyleScope narrow={props.narrow}><TaskWorkspaceRoom key={props.view.roomId} {...props} resetPath={resetPath}/></TaskBoardStyleScope>;
}
// 0.17.0: a room change resets layers; a remount of the same room restores its cached path.
function TaskWorkspaceRoom({view:initial,hostId,mode,navigation,onReturn,onBack,verified:provided,resetPath}:Props&{resetPath:boolean}){
 const own=useVerifiedRoom(hostId,provided?null:initial.roomId),verified=provided??own,sourceView=verified.view??initial;
 const now=useSecondTick(!!sourceView.tasks?.some(t=>t.confirmedAt&&!t.endedAt)||!!sourceView.controllerBanner||sourceView.lines.some(l=>!l.done&&['running','dispatching','permission'].includes(l.phase))),view=advanceControllerView(sourceView,now);
 const p=usePalette(),dimensions=useWindowDimensions(),actions=useControllerActions(view.roomId,view.baseSeq),catalog=useCatalog(),options=useControllerOptions();
 const ui=<T,>(key:string,value:T)=>useCachedUi(view.roomId,mode,'v7-'+key,value);
 const [storedPath,setPath]=ui<LayerPath>('path',{}),[round,setRound]=ui<number|null>('round',null),resetOnMount=useRef(resetPath);
 const path=validLayerPath(view,resetOnMount.current?{}:storedPath);
 useEffect(()=>{resetOnMount.current=false;if(storedPath.taskId!==path.taskId||storedPath.lineId!==path.lineId)setPath(path);},[view.roomId,storedPath.taskId,storedPath.lineId,path.taskId,path.lineId]);
 const [rules,setRules]=ui('rules',false),[history,setHistory]=ui('history',false),[record,setRecord]=ui('record',false),[bind,setBind]=ui('bind',false),[chosen,setChosen]=ui('chosen','');
 const [confirm,setConfirm]=ui<Confirm|null>('confirm',null),[archive,setArchive]=ui('archive',false),[brief,setBrief]=ui<{line:string;round:number}|null>('brief',null),[report,setReport]=ui<{line:string;round:number}|null>('report',null);
 const [preview,setPreview]=ui<{line:string;round:number}|null>('preview',null);
 const [peek,setPeek]=ui<string[]|null>('peek',null),[reject,setReject]=ui<string[]|null>('reject',null),[reason,setReason]=ui('reason',''),[notice,setNotice]=ui<string|null>('notice',null);
 const [choice,setChoice]=ui<{line:string;restart:boolean}|null>('choice',null),[note,setNote]=ui('note',''),[tier,setTier]=ui('tier',''),[model,setModel]=ui('model',''),[session,setSession]=ui<ReworkSession>('session',null),[selected,setSelected]=ui<Record<string,number[]>>('processes',{});
 const disabled=verified.stale||!view.health.ready||view.closed;
 const run=async(action:Parameters<typeof actions.run>[0],payload:Record<string,unknown>,base=view.baseSeq)=>{
  if(!actions.isWritable()||!verified.isFresh()||!view.health.ready||view.closed&&action!=='archive-retry')return false;
  const ok=await actions.run(action,payload,base);void verified.refresh();return ok;
 };
 const latest=useRef(view);latest.current=view;
 const openLine=(id:string)=>{setRound(null);setPath(linePath(latest.current,id));};
 useEffect(()=>(mode==='panel'?observePanelLine:observePageLine)(hostId,view.roomId,target=>{
  if(target==='@controller-bind')setBind(true);else if(target)openLine(target);else setPath({});
 }),[hostId,view.roomId,mode]);
 const back=()=>{if(path.taskId)setPath(parentPath(path));};
 const startChoice=(id:string,restart:boolean)=>{setChoice({line:id,restart});setNote('');setTier('');setModel('');setSession(null);};
 const openAgent=(id?:string|null)=>{if(id)navigation?.openAgent({agentId:id});};
 const line=view.lines.find(l=>l.id===path.lineId),task=view.tasks?.find(t=>t.id===path.taskId);
 const elapsed=(l:ControllerLineView,r:ControllerRoundView)=>r.elapsedMs+(!r.clock&&!l.done&&r.n===l.current?.n&&!r.unobserved&&['running','permission'].includes(r.phase)?Math.max(0,now-firstSeen(roundClockKey(view.roomId,l.id,r.n,r.elapsedMs))):0);
 const ask=(action:Confirm['action'],payload:Record<string,unknown>,text:string)=>setConfirm({action,payload,text});
 const box={padding:12,gap:8,borderRadius:9,borderWidth:1,borderColor:p.t.border,backgroundColor:p.t.surface};
 const warning={...box,borderColor:p.t.warnLine,backgroundColor:p.t.warnSoft};
 const menu=[
  ...(mode==='standalone'&&onReturn&&onBack?[{id:'rooms-list',label:'返回房间列表',onPress:onBack}]:[]),
  {id:'pause',label:view.paused?'恢复':'暂停整个房间',disabled,onPress:()=>void run(view.paused?'unpause':'pause',{})},
  {id:'rules',label:'规则表',onPress:()=>setRules(true)},
  {id:'dispatch-records',label:'派活记录',onPress:()=>setHistory(true)},
  {id:'send-now',label:'现在就送',disabled:disabled||!view.notices.length,onPress:()=>ask('send-now',{acknowledged:true,pendingCount:view.controller.pendingCount},`会打断总控，并取消 ${view.controller.pendingCount} 个待批准请求。`)},
  {id:'record',label:'记录',onPress:()=>setRecord(true)},
  {id:'regive',label:'重给开场信息',disabled,onPress:()=>void run('regive',{})},
  {id:'bind',label:'换总控',disabled,onPress:()=>setBind(true)},
  {id:'finish',label:'结束任务台',danger:true,disabled,onPress:()=>{setArchive(false);ask('finish',{},FINISH_TEXT);}},
  {id:'version',label:'插件版本 '+PLUGIN_VERSION,disabled:true,onPress:()=>{}},
 ];
 const summary=<View testID="task-overview" style={{flex:1,minHeight:0}}>
  <View style={[p.row,{padding:12,borderBottomWidth:1,borderColor:p.t.border}]}>{mode==='standalone'?<Button business={false} icon="ChevronLeft" label={onReturn?"回到对话":"返回房间列表"} kind="ghost" onPress={onReturn??onBack??(()=>{})} testID={onReturn?"controller-return":"controller-back"}/>:p.narrow&&onReturn?<Button business={false} icon="ChevronLeft" a11yLabel="回到对话" kind="ghost" onPress={onReturn} testID="controller-return"/>:null}<Text testID="panel-title" style={[p.strong,{flex:1}]}>{view.shortName} · 任务台</Text><View testID="panel-freshness" style={[p.row,{gap:4}]}><View style={{width:6,height:6,borderRadius:3,backgroundColor:verified.stale?p.t.warn:p.t.faint}}/><Text style={p.faint}>{verified.label}</Text></View><MenuButton icon="Ellipsis" a11yLabel="房间更多" items={menu}/></View>
  <ScrollView testID="task-page" contentContainerStyle={{padding:12,gap:16}}>
   <TaskStatsLine view={view}/>
   {verified.stale?<ConnectionBanner message={verified.connectionMessage} onRetry={()=>void verified.refresh()}/>:null}
   <ControllerBanner view={view} disabled={disabled} onBind={()=>setBind(true)} onRestart={()=>run('restart-controller',{acknowledged:true,pendingCount:view.controller.pendingCount})}/>
   {view.closed?<Text style={p.small}>房间已结束 · 记录只读</Text>:null}
   {view.paused?<Text style={[p.small,{color:p.t.warn}]}>房间已暂停；正在跑的线继续，回报保留排队。</Text>:null}
   {view.health.error||!view.health.ready?<Text style={[p.small,{color:p.t.warn}]}>{readOnlyExplanation(view.health.error)||view.health.text}</Text>:null}
   {view.health.derived?.map((d,i)=><Text key={i} style={[p.small,{color:p.t.warn}]}>{d.part}：{d.reason}</Text>)}
   {queuedReportCount(view.notices)?<View style={[box,p.row,{backgroundColor:p.t.infoSoft,borderColor:p.t.infoLine}]}><Text style={[p.small,{flex:1,color:p.t.info}]}>待送总控 {queuedReportCount(view.notices)} 条</Text><Button label="现在就送" kind="ghost" onPress={()=>ask('send-now',{acknowledged:true,pendingCount:view.controller.pendingCount},`会打断总控，并取消 ${view.controller.pendingCount} 个待批准请求。`)} testID="controller-send-now"/></View>:null}
   {view.notices.filter(n=>n.status==='unknown').map(n=><View key={n.id} style={warning}><Text style={[p.small,{color:p.t.warn}]}>送达不明：{n.error}</Text><View style={[p.row,{flexWrap:'wrap'}]}><Button label="按已送处理" onPress={()=>run('notice-decision',{noticeId:n.id,decision:'delivered'})}/><Button label="用原编号重发" onPress={()=>run('notice-decision',{noticeId:n.id,decision:'retry'})}/></View></View>)}
   {view.archives?.filter(a=>['failed','unknown','deferred'].includes(a.status)).map(a=><View key={a.id} style={warning}><Text style={p.small}>归档待处理 · {a.lineId??'总控'}：{a.reason}</Text><Button business={false} label="重试归档" disabled={verified.stale||!view.health.ready||actions.pending} onPress={()=>run('archive-retry',{archiveId:a.id})}/></View>)}
   <Collapse open={view.attention.length>0} exitDelay={500}><View testID="task-page-waiting" style={{gap:8}}><Text style={[p.small,{fontSize:12}]}>等你 <Text style={p.faint}>{view.attentionCount}</Text></Text><View style={{borderWidth:1,borderColor:p.t.warnLine,backgroundColor:p.t.warnSoft,borderRadius:10,overflow:'hidden'}}><PresenceList animate={!verified.stale} items={view.attention.map(item=>({id:item.id,node:attentionRows(view,item,p,{board:true,button:Button,run:(action,payload)=>{if(action==='reject'){setReject([String(payload.pendingId)]);setReason('');return;}return run(action,payload);},openRoom:()=>setPath({}),openAgent,approvePeek:setPeek,notice:id=>setNotice(id??null),detail:id=>id&&openLine(id),onText:()=>openAgent(view.controller.agentId)})}))}/></View></View></Collapse>
   <TaskBoard view={view} animate={!verified.stale} onOpenTask={taskId=>setPath({taskId})}/>
   {view.lines.some(l=>!view.tasks?.some(t=>t.stages.some(s=>s.lineIds.includes(l.id))))?<Button business={false} label="未归入任务的线" kind="ghost" onPress={()=>setPath({taskId:'@lines'})}/>:null}
  </ScrollView>
 </View>;
 const renderLine=(id:string)=>{
  const l=view.lines.find(l=>l.id===id);if(!l)return null;const status=linePresentation(l),error=l.phase==='error'||!!l.current?.aborted,tone=lineColor(p.t,l,l.current);
  return <Pressable testID={`task-line-${id}`} accessibilityRole="button" accessibilityLabel={`${id} ${l.title} ${status.label}`} onPress={()=>openLine(id)} style={({pressed})=>[p.row,{paddingVertical:7,paddingHorizontal:10,borderRadius:8,borderWidth:1,borderColor:p.t.border,backgroundColor:pressed?p.t.surface2:p.t.bg}]}><Tile provider={l.current?.config.provider??'unknown'} size="xs"/><Text style={p.faint}>{id}</Text><Text style={[p.body,{flex:1,minWidth:0}]} numberOfLines={1}>{l.title}</Text><StatusChip color={tone} label={statusLabel(error?'error':l.done?'done':l.current?.quiet?'blocked':l.phase)}/><Icon name="ChevronRight" size={14} color={p.t.faint}/></Pressable>;
 };
 const r=line?.rounds.find(r=>r.n===(round??line.current?.n))??line?.current;
 const isCurrent=!!line&&!!r&&r.n===line.current?.n&&!line.done;
 const ids=line?selected[line.id]??[]:[];
 const lineBody=<View testID="controller-detail" style={{flex:1,minHeight:0}}><View style={{padding:12,gap:6,borderBottomWidth:1,borderColor:p.t.border}}><Button business={false} icon="ChevronLeft" label={task?`${task.id} ${task.title}`:'任务线'} kind="ghost" style={{alignSelf:'flex-start'}} onPress={back} testID="line-detail-back"/><Text style={p.title}>{line?`${line.id} ${line.title}`:'任务线已不在账本里'}</Text><Text style={p.small}>{task?.stages.find(s=>s.lineIds.includes(line?.id??''))?.id} {task?.stages.find(s=>s.lineIds.includes(line?.id??''))?.name} · 第 {r?.n??1} 轮</Text></View><ScrollView contentContainerStyle={{padding:12,gap:16}}>{line&&r?<>
  <View style={{gap:7,padding:10,borderRadius:8,backgroundColor:p.t.bg,borderWidth:1,borderColor:p.t.border}}><View style={p.row}><FadeSwap changeKey={`${r.phase}|${r.aborted??''}|${!!r.quiet}|${!!r.waiting}|${line.done}`}><StatusChip testID="line-status" color={lineColor(p.t,{done:line.done&&r.n===line.current?.n,phase:r.phase},r)} label={statusLabel(r.aborted?'aborted':line.done&&r.n===line.current?.n?'done':r.quiet?'blocked':r.phase)}/></FadeSwap><Text style={p.small}>用时 {fmtDuration(elapsed(line,r))}</Text></View><View style={p.row}><Tile provider={r.config.provider} size="sm"/><Text style={p.small}>{providerDisplayName(r.config.provider)} · {r.config.alias??r.requestedTier}</Text></View>{r.phase==='running'?<><Text style={p.body}>在做：{r.action||'运行中'}</Text><Text style={p.faint}>最后动作 {r.actionAt?ago(r.actionAt):'未知'}</Text></>:null}{r.unobserved?<Text style={p.small}>期间未观察，用时仅含观察到的运行时间</Text>:null}{r.phase==='dispatching'&&r.dispatch?<DispatchSteps dispatch={r.dispatch} now={now}/>:null}</View>
  <Collapse open={r.phase==='error'||!!r.aborted||r.phase==='interrupted'||r.phase==='stopped'||!!r.quiet||!!r.dispatchUnknown}><View testID="line-exception" style={[warning,r.phase==='error'||r.aborted?{borderColor:p.t.danger,backgroundColor:p.t.surface}:{}]}><Text style={[p.body,{color:r.phase==='error'||r.aborted?p.t.danger:p.t.warn}]}>{r.aborted||r.phase==='error'&&r.action||r.phase==='interrupted'&&`守护进程重启打断了本轮；最近动作：${r.action}`||r.phase==='stopped'&&'本轮已停止'||r.dispatchUnknown&&'派出结果未知，请按原编号核对'||`${Math.round(view.rules.policies.quietMs/60000)} 分钟没有动静`}</Text><Text style={p.small}>{isCurrent?'已把情况排队告诉总控；也可以在这里处理。':'这一轮的异常记录；处理动作在当前轮次。'}</Text>{isCurrent?<View style={[p.row,{flexWrap:'wrap'}]}>{r.dispatchUnknown?<Button label="用原编号核对并重试" onPress={()=>run('retry-dispatch',{line:line.id})}/>:null}{r.phase==='interrupted'||r.phase==='stopped'?<Button label="接着做" disabled={view.paused} onPress={()=>startChoice(line.id,false)}/>:null}{r.phase==='interrupted'||r.phase==='stopped'?<Button label="重新开始" disabled={view.paused} onPress={()=>startChoice(line.id,true)} testID={`restart-${line.id}`}/>:null}{['interrupted','stopped','error','queued','delivered'].includes(r.phase)?<Button label="返工 / 改派" disabled={view.paused} onPress={()=>startChoice(line.id,false)}/>:null}{r.phase==='error'||r.aborted?<Button label="放弃这一轮" kind="ghost" onPress={()=>ask('abandon',{line:line.id,note:'主持人放弃这一轮'},'停止并核对本轮残留，归档该线记录里的会话和工作区，然后允许收尾。')}/>:null}</View>:null}</View></Collapse>
  {(r.processes.length||r.processError)?<View testID="line-processes" style={warning}><Text style={p.strong}>{r.processes.length?'回合已取消，命令还在跑':'回合已取消，进程归属尚未核对'}</Text>{r.processError?<Text style={p.small}>{r.processError}</Text>:null}{r.processes.map(proc=><View key={proc.pid} style={{gap:4}}><Check on={ids.includes(proc.pid)} label={`PID ${proc.pid} · ${fmtDuration(proc.elapsed_ms??0)}`} onPress={()=>setSelected(old=>({...old,[line.id]:ids.includes(proc.pid)?ids.filter(id=>id!==proc.pid):[...ids,proc.pid]}))}/><Text style={p.mono} selectable>{proc.summary??'命令摘要未取得'}</Text></View>)}{isCurrent?<><Button label={`结束选中的 ${ids.length} 个进程`} disabled={!ids.length} onPress={()=>ask('kill',{line:line.id,pids:ids},`结束前会重新核对 ${ids.join('、')} 的创建时间与命令身份。`)}/><Button business={false} label="先留着" kind="ghost" onPress={()=>setSelected(old=>({...old,[line.id]:[]}))}/>{r.processError?<><Button label="已自行检查、无残留" onPress={()=>ask('confirm-processes-clear',{line:line.id,acknowledged:true},'请确认已自行检查本轮全部进程，确实没有残留；确认会写进房间记录。')}/><Button label="重新核对" onPress={()=>run('stop',{line:line.id})}/></>:null}</>:null}</View>:null}
  <Collapse open={!!r.checks?.length}><View testID="line-checks" style={{gap:8}}><Text style={p.strong}>结果核对 {r.checks?.filter(c=>c.status==='passed').length}/{r.checks?.length} 通过</Text><CheckFacts round={r}/></View></Collapse>
  <Collapse open={!!(r.report||r.resultPath)} delay={60}><View testID="line-report" style={{gap:8}}><Text style={p.strong}>回报</Text><Text style={p.body} numberOfLines={4}>{r.report||'尚未取得'}</Text>{r.injectionRules?.length?<Text style={[p.small,{color:p.t.warn}]}>⚠ 回报里有像指令的文字</Text>:null}<View style={[p.row,{flexWrap:'wrap'}]}><Button business={false} label="回报全文" onPress={()=>setReport({line:line.id,round:r.n})}/>{r.resultPath?<Button business={false} label="看结果文件" onPress={()=>setPreview({line:line.id,round:r.n})} testID={`result-preview-${line.id}-${r.n}`}/>:null}</View>{r.verdict?<Text style={p.small}>文件原文结论：{r.verdict}</Text>:null}</View></Collapse>
  <Collapse open={isCurrent&&['queued','delivered','stopped','error'].includes(line.phase)} delay={120}><View testID="line-primary-actions" style={p.row}>{canDeliveryNext(line,r.n)?<Button label="开终验" kind="primary" disabled={view.paused} style={{flex:1}} onPress={()=>run('delivery-review',{line:line.id,round:r.n})}/>:null}<Button label="返工" disabled={view.paused} style={{flex:1}} onPress={()=>startChoice(line.id,false)} testID={`rework-${line.id}`}/>{line.phase==='stopped'&&r.agentId&&!r.aborted?<Button label="继续原任务" onPress={()=>run('resume',{line:line.id})}/>:null}</View></Collapse>
  <View style={[p.row,{flexWrap:'wrap',borderTopWidth:1,borderColor:p.t.border,paddingTop:12}]}><Button business={false} label="打开会话" kind="ghost" size="sm" disabled={!r.agentId} onPress={()=>openAgent(r.agentId)}/><Button business={false} label="任务单" kind="ghost" size="sm" onPress={()=>setBrief({line:line.id,round:r.n})}/>{isCurrent&&canStopLine(line)?<Button label={line.phase==='dispatching'?'取消派出':'停止'} kind="ghost" size="sm" onPress={()=>ask('stop',{line:line.id},`取消 ${line.id} 当前回合，再核对它启动的残留进程。`)}/>:null}{isCurrent&&['queued','delivered','stopped','error'].includes(line.phase)?<Button label="收尾" kind="ghost" size="sm" onPress={()=>run('done',{line:line.id})}/>:null}{line.done?<Button label="归档" kind="ghost" size="sm" disabled={line.archived} onPress={()=>run('archive-line',{line:line.id})}/>:null}</View>
  <View testID="line-rounds" style={{gap:8}}><Text style={p.small}>轮次</Text><View style={[p.row,{flexWrap:'wrap'}]}>{line.rounds.map(item=><Button key={item.n} business={false} label={`${item.role==='review'?'终验':'实施'} r${item.n}`} kind="secondary" style={item.n===r.n?{borderColor:p.t.fg}:undefined} onPress={()=>setRound(item.n)}/>)}</View></View>
 </>:null}</ScrollView></View>;
 const briefLine=view.lines.find(l=>l.id===brief?.line),briefRound=briefLine?.rounds.find(r=>r.n===brief?.round);
 const previewLine=view.lines.find(l=>l.id===preview?.line),previewRound=previewLine?.rounds.find(r=>r.n===preview?.round);
 const reportRound=view.lines.find(l=>l.id===report?.line)?.rounds.find(r=>r.n===report?.round);
 return <BusinessGate disabled={disabled}><View testID={mode==='panel'?'controller-panel':'controller-room'} style={{flex:1,minHeight:0,backgroundColor:p.t.bg}}><LayerStack depth={path.lineId?2:path.taskId?1:0} onBack={back} layers={[summary,path.taskId?<TaskDetail key={path.taskId} view={view} taskId={path.taskId} disabled={disabled} run={run} renderLine={renderLine} onBack={back}/>:null,path.lineId?lineBody:null]}/>
  {/* 0.17.0: recovery remains reachable above sheets and every navigation layer. */}
  {actions.unconfirmed?<View style={{position:'absolute',bottom:12,left:12,right:12,zIndex:100}}><RequestStatus actions={actions} canRetry={()=>verified.isFresh()&&view.health.ready&&!view.closed}/></View>:null}
  {actions.error&&!actions.unconfirmed?<View style={[p.row,{position:'absolute',bottom:12,left:12,right:12,zIndex:100,padding:8,backgroundColor:p.t.surface,borderWidth:1,borderColor:p.t.border,borderRadius:8}]}><Text style={[p.small,{flex:1,color:p.t.danger}]}>{reworkErrorText(actions.error)}</Text><Button business={false} icon="X" a11yLabel="关闭提示" kind="ghost" onPress={actions.dismissError}/></View>:null}
  {previewLine&&previewRound?.resultPath?<ResultPreview autoOpen inline sheet={Sheet} key={`${previewLine.id}-${previewRound.n}`} roomId={view.roomId} lineId={previewLine.id} round={previewRound.n} workdir={previewLine.workdir} resultPath={previewRound.resultPath} onClose={()=>setPreview(null)}/>:null}
  <Sheet open={rules} title="规则表" onClose={()=>setRules(false)} scrollable={false} narrow={false}><View style={{height:Math.max(180,Math.min(720,dimensions.height-150)),minHeight:0}}><ControllerRulesPage inSheet view={view} catalog={catalog.data} busy={actions.pending||!view.health.ready} error={actions.error} onDismissError={actions.dismissError} onBack={()=>setRules(false)} onSave={async(next,base,rulesSeq)=>{const refreshed=await verified.refresh();if(refreshed?.error)throw Error(refreshed.error);const ok=await actions.run('rules',{rules:next,rulesSeq},base);await verified.refresh();return ok;}}/></View></Sheet>
  <Sheet open={history} title="派活记录" onClose={()=>setHistory(false)}><DispatchHistory view={view}/></Sheet>
  <Sheet open={record} title="房间记录" onClose={()=>setRecord(false)}><Text style={p.small}>记录目录 · 服务端记录版本 {view.baseSeq}</Text><Text selectable style={p.mono}>{view.recordDir}</Text></Sheet>
  <Sheet open={bind} title="换总控" onClose={()=>setBind(false)}><Text style={p.small}>已有任务线照常，新总控下一条消息会收到开场信息。</Text><MenuButton label={options.data?.agents.find(a=>a.id===chosen)?.title??'选择会话'} items={(options.data?.agents??[]).map(a=>({id:a.id,label:a.title,onPress:()=>setChosen(a.id)}))}/><Button label="绑定总控" disabled={!chosen} onPress={()=>run('bind',{agentId:chosen}).then(ok=>{if(ok)setBind(false);return ok;})}/></Sheet>
  <Sheet open={!!choice} title={choice?.restart?'重新开始':'返工'} onClose={()=>setChoice(null)} testID="controller-round-choice"><RoundChoice view={view} lineId={choice?.line??null} restart={!!choice?.restart} tier={tier} model={model} onTier={setTier} onModel={setModel} session={session} onSession={setSession}/><Field value={note} onChangeText={setNote} placeholder="下一轮任务与理由" multiline/><Button label="派出下一轮" disabled={view.paused||!choice?.restart&&!note.trim()} onPress={()=>run(choice?.restart?'restart':'rework',{line:choice?.line,note,tier,model,brief:view.lines.find(l=>l.id===choice?.line)?.current?.brief,...(choice?.restart?{}:{'new-session':reworkNewSession(view,choice?.line??null,session)})}).then(ok=>{if(ok)setChoice(null);return ok;})}/></Sheet>
  <Sheet open={!!briefRound} title={`任务单 · ${brief?.line??''}`} onClose={()=>setBrief(null)}><Text selectable style={p.mono}>{briefRound?.brief}</Text><Text selectable style={p.mono}>{briefLine?.workdir}</Text><Text style={p.strong}>本轮冻结参数</Text><Text style={p.body}>{briefRound?`${providerDisplayName(briefRound.config.provider)} · ${briefRound.config.model} · 思考 ${briefRound.config.thinking??'默认'}\n快速档：${briefRound.config.fast?'开':'关'} · 权限：${briefRound.config.mode??'默认'}\n${briefRound.config.independent?'独立会话，只拿任务单和副本':'会话按房间记录复用'} · ${briefRound.config.terminal?'终端能力已开':'关闭终端能力'}\n结果约定：${briefRound.role==='review'?'REVIEW.md，末行写结论':'DELIVERY.md，末行写自检退出码'}`:''}</Text><RoundReceipt receipt={briefRound?.receipt}/><Text style={p.small}>改规则只影响之后派的轮次；这里显示本轮冻结参数。</Text></Sheet>
  <Sheet open={!!report} title={`${report?.line??''} · 回报全文`} onClose={()=>setReport(null)}><Markdownish text={reportRound?.report||'尚未取得'}/>{reportRound?<CheckFacts round={reportRound}/>:null}</Sheet>
  <Sheet open={!!peek} title="派前确认" onClose={()=>setPeek(null)}>{view.pending.filter(r=>peek?.includes(r.id)).map(r=><View key={r.id} style={{gap:8}}><Text style={p.strong}>{r.input.title}</Text><RoundReceipt receipt={r.receipt}/>{r.reason?<Text style={[p.small,{color:p.t.warn}]}>{r.reason}</Text>:null}<Button label="批准" kind="primary" disabled={view.paused} onPress={()=>run('approve',{pendingId:r.id}).then(ok=>{if(ok)setPeek(null);return ok;})}/></View>)}<Button label="不派" onPress={()=>{setReason('');setReject(peek);setPeek(null);}}/></Sheet>
  <Sheet open={!!reject} title="不派这一条" onClose={()=>setReject(null)}><Field value={reason} onChangeText={setReason} placeholder="给总控一句理由（可不填）"/><Button label="不派" kind="danger" onPress={async()=>{const alive=reject?.filter(id=>view.pending.some(p=>p.id===id))??[];const remaining=await rejectBatch(alive,view.baseSeq,(pendingId,base)=>run('reject',{pendingId,reason},base),actions.lastSeq);setReject(remaining.length?remaining:null);return !remaining.length;}}/>{reject&&!view.pending.some(r=>reject.includes(r.id))?<Text style={p.small}>{decidedElsewhereText(view.decided,reject)}</Text>:null}</Sheet>
  <Sheet open={!!notice} title="送达不明" onClose={()=>setNotice(null)}><Text style={p.body}>这条回报到底有没有到房间？按你看到的选。</Text><Button label="已送到" onPress={()=>run('notice-decision',{noticeId:notice,decision:'delivered'}).then(ok=>{if(ok)setNotice(null);return ok;})}/><Button label="重试" onPress={()=>run('notice-decision',{noticeId:notice,decision:'retry'}).then(ok=>{if(ok)setNotice(null);return ok;})}/></Sheet>
  <Sheet open={!!confirm} title={confirm?.action==='finish'?'结束任务台':confirm?.action==='send-now'?'现在就送':confirm?.action==='kill'?'结束残留进程':confirm?.action==='abandon'?'放弃这一轮':confirm?.action==='confirm-processes-clear'?'确认已自行检查、无残留':'停止任务线'} onClose={()=>{if(!actions.pending)setConfirm(null);}} testID="controller-confirm"><Text style={p.body}>{confirm?.text}</Text>{confirm?.action==='finish'?((view.controller.finishArchive??'ok')==='ok'?<Check on={archive} label="同时归档这个对话" onPress={()=>setArchive(!archive)} testID="finish-archive"/>:<Text style={p.small}>{finishArchiveNote(view.controller.finishArchive)}</Text>):null}<Button label="确认" kind={confirm?.action==='send-now'?'primary':'danger'} disabled={actions.pending} onPress={()=>confirm&&run(confirm.action,confirm.action==='finish'?{archive:archive&&(view.controller.finishArchive??'ok')==='ok'}:confirm.payload).then(ok=>{if(ok)setConfirm(null);return ok;})} testID="controller-confirm-submit"/></Sheet>
 </View></BusinessGate>;
}

function CheckFacts({round}:{round:ControllerRoundView}){
 const p=usePalette(),labels={passed:'通过',failed:'不通过',unverified:'未核对','not-applicable':'不适用'};
 return <View style={{gap:5}}><Text style={p.small}>{callerLabel(round.receipt?.callerChecked)}</Text><Text style={p.small}>派活 Git：{gitFactsLabel(round.gitPlanned)}</Text><Text style={p.small}>结束 Git：{gitFactsLabel(round.gitEnded)}</Text>{round.checks?.map(c=><Text key={c.name} style={[p.small,{color:c.status==='failed'?p.t.danger:p.t.fg2}]}>{c.status==='passed'?'✓':c.status==='failed'?'!':'○'} {checkUiName(c.name)} · {labels[c.status]}{c.detail?`（${c.detail}）`:''}</Text>)}</View>;
}
