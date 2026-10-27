import {withCacheScope} from './client/cache-scope.tsx';
import {AttentionPopover} from './client/attention-popover.tsx';
import {createHostProbe,connectionExplanation} from './shared/core/backend-connection.ts';
import {controllerStateFor,connectionStateFor,roomAttentionFor} from './client/verified-room.ts';
import {CONTRACT_VERSION} from './shared/version.ts';
import type { PluginCleanup } from '@getpaseo/plugin';
import type { PluginClientContext,PluginSurfaceProps,PluginTimelineItemProps } from '@getpaseo/plugin/client';
import { RoomsSurface } from './client/app.tsx';
import {ControllerPanel} from './client/controller-panel.tsx';
import {RoomCard} from './client/room-card.tsx';
import {OpeningCard} from './client/opening-card.tsx';
import {NotificationCard} from './client/notification-card.tsx';
import {readNotificationDisplay} from './shared/core/notification-display.ts';
import {readOpeningDisplay} from './shared/core/opening-display.ts';
import {z} from 'zod';
import type {ComponentType} from 'react';
import {ControllerCreate} from './client/controller-create.tsx';
import {ControllerTakeover,type TakeoverInput} from './client/controller-takeover.tsx';
import {ControllerSelect,listActiveAgents,type WorkspaceAgent} from './client/controller-select.tsx';
import {ControllerSettings} from './client/controller-settings.tsx';
import {openRoomView} from './client/panel-target.ts';
import {Dimensions,Text,View} from 'react-native';
import {Icon} from '@getpaseo/plugin/client/react-native';
import type {PluginButtonRegistration,PluginButtonIconProps,PluginButtonContentProps,PluginButtonBehavior} from '@getpaseo/plugin/client';
import {controllerEntriesRpc} from './shared/contracts.ts';
import { catalogRpc, listRpc } from './shared/contracts.ts';

// 0.15: no sidebar entry; the rooms screen stays registered for pages opened from a conversation.

type ScreenHost={addScreen?:(spec:{id:string;title:string;Component:ComponentType<PluginSurfaceProps>})=>PluginCleanup};
type EntryProps=PluginSurfaceProps&{params?:Readonly<Record<string,string>>};
/** Registers a titled screen; falls back to the legacy untitled addSurface on hosts without addScreen. */
function addScreen(client:PluginClientContext,id:string,title:string,Component:ComponentType<PluginSurfaceProps>):PluginCleanup{
  const host=client as PluginClientContext&ScreenHost;
  return typeof host.addScreen==='function'?host.addScreen({id,title,Component}):client.addSurface(id,Component);
}

export default function contribute(client: PluginClientContext) {
  let takeover:TakeoverInput|null=null;
  let createWorkspaceId='',selectWorkspaceId='';
  // 0.15.5: route params keep workspace intent with its page; older hosts keep the existing closure transport.
  const openEntry=(screenId:string,workspaceId='')=>{const host=client as PluginClientContext&{openScreen?:(input:{screenId:string;params:Record<string,string>})=>void};createWorkspaceId=screenId==='room-create'?workspaceId:'';selectWorkspaceId=screenId==='room-select'?workspaceId:'';if(typeof host.openScreen==='function')host.openScreen({screenId,params:workspaceId?{workspaceId}:{}});else client.openSurface(screenId);};
  const workspaceFor=(props:EntryProps,fallback:string)=>props.params===undefined?fallback:props.params.workspaceId??'';
  const openTakeover=(input:TakeoverInput,openLegacy=()=>client.openSurface('room-takeover'))=>{
    const host=client as PluginClientContext&{openScreen?:(input:{screenId:string;params:Record<string,string>})=>void};
    if(typeof host.openScreen==='function')host.openScreen({screenId:'room-takeover',params:{agentId:input.agent.id,workspaceId:input.workspace.id}});
    else{takeover=input;openLegacy();}
  };
  const mobileTarget=(key:string)=>{const target=mobileTargets.get(key);if(!target?.agentId||!target.workspaceId)throw Error('当前对话未确认，请重新打开任务台菜单');return target;};
  const openMobileTakeover=async(key:string)=>{
    const {agentId,workspaceId}=mobileTarget(key),workspace=client.paseo.workspaces.ref(workspaceId);
    const [result]=await Promise.all([client.paseo.agents.ref(agentId).refresh(),workspace.refresh()]);
    const agent=result?.agent,current=mobileTarget(key);
    if(stopped||current.agentId!==agentId||current.workspaceId!==workspaceId||!agent||agent.id!==agentId||agent.archivedAt||agent.workspaceId!==workspaceId||!workspace.directory||entries.some(e=>e.agentId===agentId&&e.workspaceId===workspaceId)||!['claude','codex','devin'].includes(agent.provider))throw Error('对话状态已变化，请重新打开任务台菜单');
    openTakeover({agent,workspace:{id:workspaceId,directory:workspace.directory}});
  };
  const TakeoverSurface=withCacheScope((props:EntryProps)=>{
    const target=props.params===undefined?undefined:props.params.agentId&&props.params.workspaceId?{agentId:props.params.agentId,workspaceId:props.params.workspaceId}:null;
    return <ControllerTakeover key={target?JSON.stringify(target):takeover?.agent.id??'hint'} {...props} client={client} input={takeover} target={target} onTakenOver={()=>{wake();void refreshMobileAgents(true);}}/>;
  });
  // F4-I5: the host context has addScreen({id,title,Component}) at runtime (the SDK d.ts only declares
  // the legacy addSurface(id,C), which is addScreen with title=id — hence the old `room-takeover` title).
  // Ids stay ASCII (host rule ^[a-z][a-z0-9-]*$); the page chrome gets a readable title.
  const removeTakeoverSurface=addScreen(client,'room-takeover','新建任务台',TakeoverSurface);
  const removeSlash=client.addSlashCommand({name:'room',description:'任务台：使用当前对话，接入任务台',argumentHint:'',context:'agent',onSubmit:ctx=>openTakeover({agent:ctx.agent,workspace:ctx.workspace},()=>ctx.openSurface('room-takeover'))});
  const removeSelect=addScreen(client,'room-select','选择用于任务台的对话',withCacheScope((props:EntryProps)=>{const workspaceId=workspaceFor(props,selectWorkspaceId);return <ControllerSelect key={workspaceId} {...props} client={client} workspaceId={workspaceId} onPick={openTakeover} onCreate={()=>openEntry('room-create',workspaceId)}/>;}));
  const removeCreate=addScreen(client,'room-create','新建任务台',withCacheScope((props:EntryProps)=>{const workspaceId=workspaceFor(props,createWorkspaceId);return <ControllerCreate key={workspaceId||'blank'} {...props} client={client} initialWorkspaceId={workspaceId}/>;}));
  const removeSettings=client.addSettingsScreen({id:'room-controllers',title:'任务台设置',icon:'ListChecks',Component:withCacheScope(ControllerSettings)});
  const removeCreateCommand=client.addCommandCenterItem({id:'new-room',title:'新建任务台',icon:'Plus',keywords:['新建','任务台','room'],context:'global',onSelect:()=>openEntry('room-create')});
  const removeSurface = addScreen(client,'rooms','任务台',withCacheScope(RoomsSurface));
  const removePanel=client.addWorkspacePanel({id:'room-agent',title:'任务台',icon:'ListChecks',context:'agent',locations:['explorer','workspace'],Component:withCacheScope(ControllerPanel)});
   const removeCards=client.addTimelineRenderer({kind:'room-card',version:1,schema:z.unknown(),Component:withCacheScope((props:PluginTimelineItemProps)=><RoomCard {...props} client={client}/>)});
   const removeOpening=client.addTimelineRenderer({kind:'room-opening',version:1,schema:z.object({roomId:z.string().uuid(),instructions:z.string(),message:z.string()}),Component:OpeningCard});
   const removeOpeningTransform=client.addTimelineTransformer({id:'room-opening-fold',query:{itemType:'user_message'},transform:({item})=>{const data=readOpeningDisplay(item.text);return data?{items:[{type:'plugin',kind:'room-opening',version:1,data:{...data}}]}:undefined;}});
  const removeNotification=client.addTimelineRenderer({kind:'room-notification',version:1,schema:z.object({roomId:z.string().uuid(),title:z.string(),summary:z.string(),fullText:z.string()}),Component:NotificationCard});
  const removeNotificationTransform=client.addTimelineTransformer({id:'room-notification-fold',query:{itemType:'user_message'},transform:({item})=>{const data=readNotificationDisplay(item.text);return data?{items:[{type:'plugin',kind:'room-notification',version:1,data:{...data}}]}:undefined;}});
  const removePanelCommand=client.addCommandCenterItem({id:'room-panel',title:'打开任务台面板',icon:'ListChecks',context:'agent',onSelect:ctx=>ctx.openPanel('room-agent',{location:'explorer'})});
  const removeRoomsCommand=client.addCommandCenterItem({ id: 'open-rooms', title: '任务台列表', icon: 'ListChecks', keywords: ['room', '任务台', '任务', '列表', '多方讨论'], context: 'global', onSelect: ctx => ctx.openSurface('rooms') });

  let failures=0,sidebarPollMs=60000;
  const hostProbe=createHostProbe(()=>client.paseo.workspaces.list(),()=>Date.now(),()=>{if(!stopped)updateButtons();});
  let stopped=false,lastVerified=0,timer:ReturnType<typeof setTimeout>|null=null;
  const pills=new Map<string,PluginButtonRegistration>(),headers=new Map<string,PluginButtonRegistration>();
  const mobilePills=new Map<string,PluginButtonRegistration>();
  const mobileTargets=new Map<string,{agentId:string;workspaceId:string}>();
  const pillModes=new Map<string,'action'|'popover'>();
  // 0.15.5: the host's xs/sm breakpoints are exactly width < 720; Dimensions also observes resize while hidden pills are unmounted.
  let compact=Dimensions.get('window').width<720,mobileAgents:WorkspaceAgent[]=[];
  let entries:Record<string,unknown>[]=[],workspaces:Record<string,unknown>[]=[];
  const entryHosts=new Map<string,{id:string;compact:boolean;agentId?:string;workspaceId?:string}>();
  // Logged once per message: the 1 s refresh would otherwise flood the console.
  const warned=new Set<string>();
  const warnOnce=(what:string,error:unknown)=>{const text=what+'：'+(error instanceof Error?error.message:String(error));if(warned.has(text))return;warned.add(text);try{(globalThis as {console?:Console}).console?.warn('[任务台] '+text);}catch{}};
  function updateButtons(){
    const stale=!lastVerified||Date.now()-lastVerified>30000,liveKeys=new Set<string>();
    for(const entry of entries){
      const agentId=String(entry.agentId),workspaceId=String(entry.workspaceId),key=workspaceId+'/'+agentId;liveKeys.add(key);
      const connection=entryHosts.get(key)?connectionStateFor(entryHosts.get(key)!.id,String(entry.roomId)):null,connectionMessage=connection?.message??connectionExplanation(failures,hostProbe.status),controller=entryHosts.get(key)?controllerStateFor(entryHosts.get(key)!.id,String(entry.roomId)):null,controllerWarning=controller?.observed?controller.warning:!!entry.controllerWarning,warning=!!connectionMessage||controllerWarning;
      // F4-P1: the host rejects an empty title (validateButton: "Plugin button needs title"); on the phone
      // that throw kills the app. Composer pills draw `label ?? title` in the muted text colour and clip
      // the icon to a 16 px slot, so the warning state keeps a non-empty title and label and turns the
      // icon slot into a yellow badge (the only coloured channel a pill has).
      const warnColor=(props:PluginButtonIconProps)=>props.theme?.colors?.statusWarning??'#b77900';
      const PillIcon=(props:PluginButtonIconProps)=>{entryHosts.set(key,{id:props.host.id,compact:props.layout.compact,agentId:props.context==='agent'?props.agentId:undefined,workspaceId:props.workspaceId});if(!warning)return <Icon name="ListChecks" size={props.size} color={props.color}/>;return <View accessibilityLabel={label} style={{width:props.size,height:props.size,borderRadius:props.size/2,alignItems:'center',justifyContent:'center',backgroundColor:warnColor(props)}}><Text style={{fontSize:Math.min(12,props.size*0.75),fontWeight:'800',lineHeight:props.size,color:props.theme?.colors?.surface0??'#fff'}}>!</Text></View>;};
      // A room the client already watches refreshes its view every poll; fold its live
      // attention count into the pill instead of waiting for the 60 s list RPC (B3).
      const liveCount=entryHosts.get(key)?roomAttentionFor(entryHosts.get(key)!.id,String(entry.roomId)):null;
      const count=liveCount??Number(entry.attentionCount??0);
      const entryLabel=entry.role==='controller'&&count>0?`任务台 · ${count} 件等你`:String(entry.label||'任务台');
      const label=connectionMessage?(connectionMessage.includes('和 Paseo')?'连接断开':'后台没响应'):controllerWarning?'总控没应答':entryLabel;
      const mode=entry.role==='controller'&&(controller?.popoverCount??Number(entry.popoverCount??0))>0?'popover':'action';
      const Content=withCacheScope((props:PluginButtonContentProps)=><AttentionPopover {...props} client={client} roomId={String(entry.roomId)}/>);
      const behavior:PluginButtonBehavior=mode==='popover'?{kind:'popover',Content}:{kind:'action',onPress:()=>{const host=entryHosts.get(key),target=host&&entries.find(e=>e.agentId===host.agentId&&e.workspaceId===host.workspaceId);if(!host||!target?.controllerAgentId||!target.controllerWorkspaceId)return;openRoomView(client,{host:host.id,room:String(target.roomId),agentId:String(target.controllerAgentId),workspaceId:String(target.controllerWorkspaceId),compact:host.compact,line:target.lineId?String(target.lineId):null,from:host.agentId});}};
      const button={title:warning?'任务台 · '+label:label,label,icon:PillIcon,disabled:!entry.controllerAgentId||!entry.controllerWorkspaceId,behavior};
      // A rejected update must never escape a timer (fatal on the phone); keep the last good pill.
      // 0.16.0: only switch behavior when its kind changes; presentation updates keep an open popover alive.
      try{const current=pills.get(key);if(current){const {behavior,...presentation}=button;current.update(pillModes.get(key)===mode?presentation:button);}else pills.set(key,client.addComposerPill({id:'room-pill-'+agentId.toLowerCase().replace(/[^a-z0-9-]/g,'-'),workspaceId,agentId,button}));pillModes.set(key,mode);}catch(error){warnOnce('输入框旁的任务台按钮更新失败',error);}
    }
    for(const [key,handle] of pills)if(!liveKeys.has(key)){handle.remove();pills.delete(key);pillModes.delete(key);}
    const workspaceKeys=new Set(workspaces.map(w=>String(w.id)));
    for(const [key,handle] of headers)if(!workspaceKeys.has(key)){handle.remove();headers.delete(key);}
    for(const workspace of workspaces){
      const workspaceId=String(workspace.id),IconBadge=(props:PluginButtonIconProps)=>{const controllers=entries.filter(e=>e.workspaceId===props.workspaceId&&e.role==='controller');const entry=props.context==='agent'?entries.find(e=>e.agentId===props.agentId):controllers.length===1?controllers[0]:null;const count=entry?.role==='controller'?(roomAttentionFor(props.host?.id??'',String(entry.roomId))??Number(entry.attentionCount)):0;return count>0?<View accessibilityLabel={count+' 件等你'} style={{width:props.size,height:props.size,borderRadius:props.size/2,alignItems:'center',justifyContent:'center',backgroundColor:props.theme.colors.statusWarning}}><Text style={{fontSize:Math.min(14,props.size*0.72),fontWeight:'700',color:props.theme.colors.surface0,lineHeight:props.size}}>{count>99?'99+':String(count)}</Text></View>:<Icon name="ListChecks" size={props.size} color={props.color}/>;};
      const button={title:'新建任务台',label:'任务台 +',icon:IconBadge,behavior:{kind:'menu' as const,items:[{kind:'item' as const,id:'takeover',title:'使用已有对话',behavior:{kind:'action' as const,onPress:()=>openEntry('room-select',workspaceId)}},{kind:'item' as const,id:'create',title:'新建对话',behavior:{kind:'action' as const,onPress:()=>openEntry('room-create',workspaceId)}}]}};
      // 0.15.5: replacing behavior closes the host menu, so polling only refreshes its presentation.
      try{const current=headers.get(workspaceId);if(current)current.update({title:button.title,label:button.label,icon:button.icon});else headers.set(workspaceId,client.addHeaderButton({id:'room-new-'+workspaceId.toLowerCase().replace(/[^a-z0-9-]/g,'-'),workspaceId,button}));}catch(error){warnOnce('顶栏的任务台按钮更新失败',error);}
    }
    const mobileKeys=new Set<string>();
    if(compact)for(const agent of mobileAgents){
      const workspaceId=agent.workspaceId;if(!workspaceId||!workspaceKeys.has(workspaceId)||entries.some(e=>e.agentId===agent.id&&e.workspaceId===workspaceId))continue;
      const key=workspaceId+'/'+agent.id;mobileKeys.add(key);if(mobilePills.has(key))continue;
      // Native hosts may reuse a contribution while rendering another conversation. Like room pills,
      // resolve actions from the rendered context instead of the agent captured during registration.
      const MobileIcon=(props:PluginButtonIconProps)=>{
        if(props.context==='agent'&&props.workspaceId)mobileTargets.set(key,{agentId:props.agentId,workspaceId:props.workspaceId});
        else mobileTargets.delete(key);
        return <Icon name="ListChecks" size={props.size} color={props.color}/>;
      };
      const supported=['claude','codex','devin'].includes(agent.provider),button={title:'新建任务台',label:'任务台 +',icon:MobileIcon,behavior:{kind:'menu' as const,items:[{kind:'item' as const,id:'takeover',title:supported?'使用当前对话':'使用当前对话（只支持 Claude、Codex、Devin）',disabled:!supported,behavior:{kind:'action' as const,onPress:()=>openMobileTakeover(key)}},{kind:'item' as const,id:'create',title:'新建对话',behavior:{kind:'action' as const,onPress:()=>openEntry('room-create',mobileTarget(key).workspaceId)}}]}};
      try{mobilePills.set(key,client.addComposerPill({id:'room-new-mobile-'+agent.id.toLowerCase().replace(/[^a-z0-9-]/g,'-'),workspaceId,agentId:agent.id,button}));}catch(error){warnOnce('窄布局的任务台入口更新失败',error);}
    }
    for(const [key,handle] of mobilePills)if(!mobileKeys.has(key)){handle.remove();mobilePills.delete(key);mobileTargets.delete(key);}
  }
  // C07 (0.13.2): one scheduler, one timer, one request in flight. Agent events only pull the
  // existing timer earlier; the next run is always scheduled in finally, never by the caller.
  const EVENT_DELAY_MS=400;
  let inFlight=false,wakeAfter=false,timerDue=Infinity;
  // Conversation snapshots are larger than room.list and have independent health and cadence.
  // Only entering compact or a verified takeover bypasses this minute interval.
  const MOBILE_POLL_MS=60000;
  let mobileTimer:ReturnType<typeof setTimeout>|null=null,mobileInFlight=false,mobileAgain=false,lastMobileRead=-Infinity;
  const clearMobileTimer=()=>{if(mobileTimer!==null)clearTimeout(mobileTimer);mobileTimer=null;};
  const refreshMobileAgents=async(force=false)=>{
    if(stopped||!compact)return;
    if(mobileInFlight){if(force)mobileAgain=true;return;}
    clearMobileTimer();
    const remaining=lastMobileRead+MOBILE_POLL_MS-Date.now();
    if(!force&&remaining>0){mobileTimer=setTimeout(()=>{mobileTimer=null;void refreshMobileAgents();},remaining);return;}
    mobileInFlight=true;lastMobileRead=Date.now();
    try{const agents=await listActiveAgents(client);if(!stopped)mobileAgents=agents;}
    catch(error){if(!stopped)warnOnce('窄布局对话列表读取失败',error);}
    finally{
      mobileInFlight=false;
      if(!stopped){
        try{updateButtons();}catch(error){warnOnce('任务台按钮刷新失败',error);}
        const again=mobileAgain;mobileAgain=false;
        if(compact){if(again)void refreshMobileAgents(true);else mobileTimer=setTimeout(()=>{mobileTimer=null;void refreshMobileAgents();},Math.max(0,lastMobileRead+MOBILE_POLL_MS-Date.now()));}
      }
    }
  };
  const schedule=(ms:number)=>{
    if(stopped)return;
    if(timer)clearTimeout(timer);
    timerDue=Date.now()+ms;timer=setTimeout(()=>{timer=null;timerDue=Infinity;void refresh();},ms);
  };
  const refresh=async()=>{
    if(stopped)return;
    if(inFlight){wakeAfter=true;return;}
    inFlight=true;wakeAfter=false;
    if(timer){clearTimeout(timer);timer=null;timerDue=Infinity;}
    try{const result=await client.rpc(listRpc,{contractVersion:CONTRACT_VERSION});if(!stopped){entries=result.entries??[];workspaces=result.workspaces??[];sidebarPollMs=result.sidebarPollMs??60000;lastVerified=Date.now();failures=0;}}
    catch{if(!stopped){failures++;if(failures>=2)void hostProbe.refresh();} /* Failed RPC never renews freshness. */ }
    finally{
      inFlight=false;
      if(!stopped){try{updateButtons();}catch(error){warnOnce('任务台按钮刷新失败',error);}schedule(wakeAfter?EVENT_DELAY_MS:sidebarPollMs);wakeAfter=false;}
    }
  };
  // F2-m2: composer pills follow agent events even with the panel closed. A burst of
  // agent_updates coalesces into the one scheduled call instead of a storm.
  const wake=()=>{
    if(stopped)return;
    if(inFlight){wakeAfter=true;return;}
    if(Date.now()+EVENT_DELAY_MS<timerDue)schedule(EVENT_DELAY_MS);
  };
  const removeAgentSub=client.paseo?.agents?.subscribe?.(()=>wake())??(()=>{});
  const dimensions=Dimensions.addEventListener('change',({window})=>{const next=window.width<720;if(next===compact||stopped)return;compact=next;updateButtons();if(compact)void refreshMobileAgents(true);else clearMobileTimer();wake();});
  const freshnessTimer=setInterval(()=>{if(!stopped){hostProbe.tick();updateButtons();}},1000);
  void refresh();
  void refreshMobileAgents();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    clearMobileTimer();
    removeAgentSub();
    dimensions.remove();
    clearInterval(freshnessTimer);
    for(const handle of pills.values())handle.remove();
    for(const handle of headers.values())handle.remove();
    for(const handle of mobilePills.values())handle.remove();
    pills.clear();headers.clear();mobilePills.clear();mobileTargets.clear();mobileAgents=[];entryHosts.clear();
    removeTakeoverSurface();removeSlash();takeover=null;removeSelect();selectWorkspaceId='';removeCreate();createWorkspaceId='';removeSettings();removeCreateCommand();removeRoomsCommand();
    removeSurface();
    removePanel();removePanelCommand();
     removeCards();
     removeOpening();removeOpeningTransform();
     removeNotification();removeNotificationTransform();
  };
}
