import type {PluginClientContext,PluginSurfaceProps} from '@getpaseo/plugin/client';
import type {PluginAgentSnapshot,PluginWorkspaceSnapshot} from '@getpaseo/plugin';
import {useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {useControllerCreate} from './controller-api.ts';
import {useRpc} from './rpc.ts';
import {openRoomView} from './panel-target.ts';
import {getRpc} from '../shared/contracts.ts';
import {controllerBypass} from '../shared/core/provider-policy.ts';
import type {ControllerView} from '../shared/core/controller-view.ts';
import {Button,Check,Field,PaletteProvider,PopoverHost,Sheet,usePalette} from './ui.tsx';

export interface TakeoverInput {agent:Pick<PluginAgentSnapshot,'id'|'title'|'provider'|'currentModeId'>;workspace:Pick<PluginWorkspaceSnapshot,'id'|'directory'>}
interface TakeoverTarget {agentId:string;workspaceId:string}
type TakeoverProps=PluginSurfaceProps&{client:PluginClientContext;input:TakeoverInput|null;target?:TakeoverTarget|null;onTakenOver?:()=>void};
export function ControllerTakeover(props:TakeoverProps){
 return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost>{props.target?<TargetTakeover key={JSON.stringify(props.target)} {...props} target={props.target}/>:props.target===undefined&&props.input?<TakeoverBody {...props} input={props.input}/>:<TakeoverHint/>}</PopoverHost></PaletteProvider>;
}
/** The route owns its target, including after another takeover page has been opened. */
function TargetTakeover(props:TakeoverProps&{target:TakeoverTarget}){
 const p=usePalette(),[input,setInput]=useState<TakeoverInput|null>(null),[error,setError]=useState<string|null>(null),[attempt,setAttempt]=useState(0);
 const {agentId,workspaceId}=props.target;
 useEffect(()=>{
  let active=true;setInput(null);setError(null);
  const read=async()=>{
   try{
    const workspace=props.client.paseo.workspaces.ref(workspaceId);
    const [result]=await Promise.all([props.client.paseo.agents.ref(agentId).refresh(),workspace.refresh()]);
    const agent=result?.agent;
    if(!agent||agent.id!==agentId||agent.archivedAt||agent.workspaceId!==workspaceId||!workspace.directory)throw Error('入口对话已变化或无法读取，请返回原对话重新打开任务台菜单');
    if(active)setInput({agent,workspace:{id:workspaceId,directory:workspace.directory}});
   }catch(e){if(active)setError(e instanceof Error?e.message:String(e));}
  };
  void read();return ()=>{active=false;};
 },[props.client,agentId,workspaceId,attempt]);
 return input?<TakeoverBody {...props} input={input}/>:<View style={{padding:24,gap:12}}><Text style={p.body} accessibilityRole={error?'alert':undefined}>{error??'正在确认入口对话…'}</Text>{error?<Button label="重试" onPress={()=>setAttempt(value=>value+1)}/>:null}</View>;
}
/** F4: opened without a conversation (e.g. from history) — a padded, readable hint instead of bare text. */
function TakeoverHint(){
 const p=usePalette();
 return <View style={{flex:1,padding:24,gap:10,backgroundColor:p.t.bg}} testID="controller-takeover-hint"><Text style={p.title} accessibilityRole="header">新建任务台</Text><Text style={[p.body,{maxWidth:560}]}>请回到要接管的普通对话（Claude、Codex 或 Devin），在输入框里输入 /room 并发送。</Text><Text style={[p.small,{maxWidth:560}]}>前面聊的内容都会保留；接管后右边会出现任务台面板。</Text></View>;
}
function TakeoverBody({input,client,onTakenOver,...props}:PluginSurfaceProps&{client:PluginClientContext;input:TakeoverInput;onTakenOver?:()=>void}){
 const p=usePalette(),create=useControllerCreate(),get=useRpc(getRpc);
 const [open,setOpen]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[switchBypass,setSwitch]=useState(false);
 const [name,setName]=useState(()=>Array.from((input.agent.title??'任务台').replace(/[^\p{L}\p{N}-]/gu,'')).slice(0,24).join('')||'任务台');
 const supported=['claude','codex','devin'].includes(input.agent.provider),needsBypass=input.agent.currentModeId!==controllerBypass(input.agent.provider);
 const cancel=()=>{if(busy)return;setOpen(false);if(props.navigation)props.navigation.openAgent({agentId:input.agent.id});else client.openSurface('rooms');};
 async function submit(){
  if(!supported||busy||needsBypass&&!switchBypass)return;
  setBusy(true);setError(null);
  try{
   const result=await create({shortName:name,projectDir:input.workspace.directory,workspaceId:input.workspace.id,controller:{source:'existing',agentId:input.agent.id,switchBypass:needsBypass&&switchBypass}});
   if(!result.ok||!result.roomId)throw Error(result.error??'接管结果未确认，请核对房间列表');
   const response=await get({roomId:result.roomId}),view=response.view as unknown as ControllerView|null;
   if(!view?.controller.agentId||!view.controller.workspaceId)throw Error(response.error??'总控绑定未核实');
   if(view.controller.agentId!==input.agent.id||view.controller.workspaceId!==input.workspace.id)throw Error('总控绑定与入口对话不一致，请返回原对话核对后重试');
   onTakenOver?.();
   setOpen(false);props.navigation?.openAgent({agentId:view.controller.agentId});
   openRoomView(client,{host:props.host.id,room:result.roomId,agentId:view.controller.agentId,workspaceId:view.controller.workspaceId,compact:props.layout.compact,from:view.controller.agentId});
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
 }
 return <Sheet open={open} title="用这个对话新建任务台？" onClose={cancel} testID="controller-takeover-modal"><View style={{gap:14}}>
  <Text style={p.strong} testID="controller-takeover-target">{input.agent.title||input.agent.id}</Text>
  <Text style={p.small}>{input.workspace.directory}</Text>
  <Text style={p.body}>前面聊的都保留，右边会出现任务台。接管不会自动发送消息。</Text>
  {supported?<><Text style={p.strong}>房间简称</Text><Field value={name} onChangeText={setName} editable={!busy} accessibilityLabel="房间简称"/>
   {needsBypass?<><Text style={[p.small,{color:p.t.warn}]}>主持人对话必须使用 bypass。确认切换后，这个会话会按 bypass 权限运行。</Text><Check on={switchBypass} onPress={()=>setSwitch(value=>!value)} label="同意切换为 bypass"/></>:null}</>:<Text style={[p.small,{color:p.t.warn}]}>这家尚未实测能作为主持人。目前只支持 Claude、Codex、Devin；请在这三家的普通对话中输入 /room。</Text>}
  {error?<Text style={[p.small,{color:p.t.danger}]}>{error}</Text>:null}
  <View style={[p.row,{justifyContent:'flex-end'}]}><Button label="先不" kind="ghost" disabled={busy} onPress={cancel}/><Button label={busy?'正在接管…':needsBypass&&switchBypass?'切换为 bypass 并创建任务台':'创建任务台'} kind="primary" disabled={busy||!supported||!name.trim()||needsBypass&&!switchBypass} onPress={()=>void submit()} testID="controller-takeover-confirm"/></View>
 </View></Sheet>;
}
