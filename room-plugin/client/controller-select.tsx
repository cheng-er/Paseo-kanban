import type {PluginClientContext,PluginSurfaceProps} from '@getpaseo/plugin/client';
import {useEffect,useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {ScrollView} from '@getpaseo/plugin/client/react-native';
import {CONTRACT_VERSION} from '../shared/version.ts';
import {listRpc} from '../shared/contracts.ts';
import {displayProvider} from '../shared/core/controller-presentation.ts';
import type {TakeoverInput} from './controller-takeover.tsx';
import {openRoomView} from './panel-target.ts';
import {Button,PaletteProvider,PopoverHost,usePalette} from './ui.tsx';

export type WorkspaceAgent=Awaited<ReturnType<PluginClientContext['paseo']['agents']['list']>>['entries'][number]['agent'];
type Agent=WorkspaceAgent;
type Entry={agentId?:unknown;workspaceId?:unknown;role?:unknown;roomId?:unknown;controllerAgentId?:unknown;controllerWorkspaceId?:unknown};
type Row={agent:Agent;entry?:Entry};
type Selection={workspace:TakeoverInput['workspace'];rows:Row[]};
const reason=(row:Row)=>row.entry?.role==='controller'?'已建任务台':row.entry?.role==='participant'?'任务线不能作为主持人':['claude','codex','devin'].includes(row.agent.provider)?'':'只支持 Claude、Codex、Devin';
export async function listActiveAgents(client:PluginClientContext):Promise<Agent[]>{
 const result:Agent[]=[],seen=new Set<string>();let cursor:string|undefined;do{const page=await client.paseo.agents.list({filter:{includeArchived:false},page:{limit:100,...(cursor?{cursor}:{})}});for(const {agent} of page.entries)if(!agent.archivedAt)result.push(agent);if(!page.pageInfo.hasMore)break;const next=page.pageInfo.nextCursor;if(!next||seen.has(next))throw Error('对话列表分页未完成，请重试');seen.add(next);cursor=next;}while(cursor);return [...new Map(result.map(a=>[a.id,a])).values()];
}
async function conversations(client:PluginClientContext,workspaceId:string):Promise<Selection>{
 const workspace=client.paseo.workspaces.ref(workspaceId),[list,rooms]=await Promise.all([listActiveAgents(client),client.rpc(listRpc,{contractVersion:CONTRACT_VERSION}),workspace.refresh()]);
 if(!workspace.directory)throw Error('工作区不存在或目录尚未读取，请重试');
 // 0.15.5: host normalizeAgentSnapshot initializes lastActivityAt from updatedAt, the SDK list snapshot's activity clock.
 const rows=list.filter(a=>a.workspaceId===workspaceId).sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)||a.id.localeCompare(b.id)).map(agent=>({agent,entry:(rooms.entries as Entry[]).find(e=>e.workspaceId===workspaceId&&e.agentId===agent.id)}));
 return {workspace:{id:workspaceId,directory:workspace.directory},rows};
}
type Props=PluginSurfaceProps&{client:PluginClientContext;workspaceId:string;onPick(input:TakeoverInput):void;onCreate():void};
export function ControllerSelect(props:Props){return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost><SelectionBody {...props}/></PopoverHost></PaletteProvider>;}
function SelectionBody({client,workspaceId,onPick,onCreate,...props}:Props){
 const p=usePalette(),[data,setData]=useState<Selection|null>(null),[error,setError]=useState<string|null>(null),[attempt,retry]=useState(0);
 useEffect(()=>{let active=true;setData(null);setError(null);void conversations(client,workspaceId).then(data=>{if(!active)return;const only=data.rows.length===1?data.rows[0]:null;if(only&&!reason(only))onPick({agent:only.agent,workspace:data.workspace});else setData(data);}).catch(e=>{if(active)setError(e instanceof Error?e.message:String(e));});return()=>{active=false;};},[client,workspaceId,onPick,attempt]);
 const cancel=()=>props.navigation?props.navigation.openWorkspace({workspaceId}):client.openSurface('rooms');
 const choose=(row:Row)=>{if(!data)return;if(row.entry?.role==='controller'){const e=row.entry;if(!e.controllerAgentId||!e.controllerWorkspaceId||!e.roomId){setError('总控绑定未确认，请重试');return;}openRoomView(client,{host:props.host.id,room:String(e.roomId),agentId:String(e.controllerAgentId),workspaceId:String(e.controllerWorkspaceId),compact:props.layout.compact,line:null,from:row.agent.id});}else if(!reason(row))onPick({agent:row.agent,workspace:data.workspace});};
 return <View style={{flex:1,padding:20,gap:16,backgroundColor:p.t.bg}} testID="controller-select"><Text style={p.title} accessibilityRole="header">选择用于任务台的对话</Text>
  {error?<View style={{gap:10}}><Text style={[p.small,{color:p.t.danger}]}>{error}</Text><Button label="重试" onPress={()=>retry(n=>n+1)}/></View>:null}
  {!data&&!error?<Text style={p.small}>正在读取本工作区的对话…</Text>:null}
  {data?<ScrollView style={{flex:1}} contentContainerStyle={{gap:10}}>{data.rows.length?data.rows.map(row=>{const status=reason(row),disabled=!!status&&status!=='已建任务台';return <Pressable key={row.agent.id} testID={'controller-select-row-'+row.agent.id} accessibilityRole="button" accessibilityLabel={row.agent.title??'未命名对话'} accessibilityState={{disabled}} disabled={disabled} onPress={disabled?undefined:()=>choose(row)} style={{padding:14,gap:6,borderWidth:1,borderColor:p.t.border,borderRadius:10,opacity:disabled?0.5:1}}><View style={[p.row,{flexWrap:'wrap'}]}><Text style={[p.strong,{flex:1}]}>{row.agent.title??'未命名对话'}</Text>{status?<Text style={p.small}>{status}</Text>:null}</View><Text style={p.small}>{displayProvider(row.agent.provider)} · 最近活动：{new Date(row.agent.updatedAt).toLocaleString()}</Text>{status==='已建任务台'?<Text style={p.small}>打开任务台</Text>:null}</Pressable>;}):<View style={{gap:14}}><Text style={p.body}>本工作区还没有对话</Text><Button label="新建对话" onPress={onCreate}/></View>}</ScrollView>:null}
  <Button label="先不" kind="ghost" onPress={cancel}/>
 </View>;
}
