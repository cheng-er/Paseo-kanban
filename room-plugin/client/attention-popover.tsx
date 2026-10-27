import {attentionEntries} from '../shared/core/attention-list.ts';
import type {PluginButtonContentProps,PluginClientContext} from '@getpaseo/plugin/client';
import {ScrollView} from '@getpaseo/plugin/client/react-native';
import {Text,View} from 'react-native';
import {attentionRows} from './attention-rows.tsx';
import {useControllerActions} from './controller-api.ts';
import {openRoomView,openAgentFromButton} from './panel-target.ts';
import {BusinessGate,Button,PaletteProvider,PopoverHost,usePalette} from './ui.tsx';
import {useVerifiedRoom} from './verified-room.ts';

export function AttentionPopover(props:PluginButtonContentProps&{client:PluginClientContext;roomId:string}){
 return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost><AttentionBody {...props}/></PopoverHost></PaletteProvider>;
}
function AttentionBody(props:PluginButtonContentProps&{client:PluginClientContext;roomId:string}){
 const p=usePalette(),verified=useVerifiedRoom(props.host.id,props.roomId),view=verified.view,actions=useControllerActions(props.roomId,view?.baseSeq);
 const entries=view?attentionEntries(view):[];
 const disabled=verified.stale||!view?.health.ready||view.closed||props.context!=='agent'||view.controller.agentId!==props.agentId||actions.pending;
 const openRoom=()=>{if(!view?.controller.agentId||!view.controller.workspaceId)return;openRoomView(props.client,{host:props.host.id,room:props.roomId,agentId:view.controller.agentId,workspaceId:view.controller.workspaceId,compact:props.layout.compact,line:null,from:props.context==='agent'?props.agentId:undefined});props.close();};
 const run=async(action:Parameters<typeof actions.run>[0],payload:Record<string,unknown>)=>{if(disabled||!verified.isFresh()||!view)return;const ok=await actions.run(action,payload,view.baseSeq);void verified.refresh();if(ok)props.close();};
 return <View style={{width:props.layout.compact?320:380,maxWidth:'100%',padding:12,gap:10}} testID="attention-popover">
  <Text style={p.strong}>等你处理（{entries.length}）</Text>
  {actions.error||verified.error?<Text style={[p.small,{color:p.t.danger}]}>{actions.error??verified.error}</Text>:null}
  {verified.stale?<Text style={p.small}>{verified.label}</Text>:null}
  <BusinessGate disabled={disabled}><ScrollView style={{maxHeight:420}}>{view?entries.flatMap(item=>attentionRows(view,item,p,{inline:true,run,openRoom,openAgent:id=>{if(id){openAgentFromButton(props.client,props.host.id,id);props.close();}},approvePeek:openRoom,notice:openRoom,detail:openRoom})):null}</ScrollView></BusinessGate>
  <Button business={false} label="打开任务台" onPress={openRoom}/>
 </View>;
}
