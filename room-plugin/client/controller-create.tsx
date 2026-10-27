import {useRpc} from './rpc.ts';
import type {PluginSurfaceProps,PluginClientContext} from '@getpaseo/plugin/client';

import {useState} from 'react';
import {Text,View,useWindowDimensions} from 'react-native';
import {useCatalog} from './api.ts';
import {ControllerCreateForm} from './controller-create-form.tsx';
import {getRpc} from '../shared/contracts.ts';
import {BusinessGate,PaletteProvider,PopoverHost,Sheet} from './ui.tsx';
import type {ControllerView} from '../shared/core/controller-view.ts';
export function ControllerCreate({client,initialWorkspaceId,...props}:PluginSurfaceProps&{client:PluginClientContext;initialWorkspaceId?:string}){
 const dimensions=useWindowDimensions();
 const catalog=useCatalog(),get=useRpc(getRpc),[open,setOpen]=useState(true),[error,setError]=useState<string|null>(null);
 return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><PopoverHost><Sheet open={open} title="新建任务台" onClose={()=>{setOpen(false);client.openSurface('rooms');}} narrow={false} scrollable={false} testID="controller-create-modal">
 <View style={{height:Math.max(340,Math.min(720,dimensions.height-190))}}>{catalog.data?<BusinessGate disabled={!catalog.isFetchedAfterMount||!!catalog.error}><ControllerCreateForm catalog={catalog.data} initialWorkspaceId={initialWorkspaceId} onCancel={()=>{setOpen(false);client.openSurface('rooms');}} onCreated={id=>{void get({roomId:id}).then(r=>{const view=r.view as unknown as ControllerView|null;if(!view?.controller.agentId||!view.controller.workspaceId){setError(r.error??'总控绑定未确认，请在任务台列表中核对');return;}if(!props.navigation){setError('宿主不支持进入会话，请从任务台列表打开总控');return;}setOpen(false);props.navigation.openAgent({agentId:view.controller.agentId});client.openPanel('room-agent',{agentId:view.controller.agentId,workspaceId:view.controller.workspaceId,location:props.layout.compact?'workspace':'explorer'});}).catch(e=>setError(String(e)));}}/></BusinessGate>:<Text>{catalog.error?String(catalog.error):'读取配置…'}</Text>}{error?<Text>{error}</Text>:null}
 </View></Sheet></PopoverHost></PaletteProvider>;
}
