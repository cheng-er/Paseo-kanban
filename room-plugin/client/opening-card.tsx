import type {PluginTimelineItemProps} from '@getpaseo/plugin/client';
import {useState} from 'react';import {Text,View} from 'react-native';
import type {OpeningDisplay} from '../shared/core/opening-display.ts';
import {Button,Markdownish,PaletteProvider,Sheet,usePalette} from './ui.tsx';
export function OpeningCard(props:PluginTimelineItemProps<OpeningDisplay>){return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><OpeningBody data={props.item.data}/></PaletteProvider>;}
function OpeningBody({data}:{data:OpeningDisplay}){
 const p=usePalette(),[open,setOpen]=useState(false);
 // R07 (plan 5a): a 任务台 opening is one line; the host's own first words, if any, stay above it.
 const tasks=/^## 任务与阶段\s*$/m.test(data.instructions),filler=/^(你已接管本房间的总控，)?请按开场说明等待主持人的任务。$/.test(data.message.trim());
 return <View style={{paddingVertical:8,gap:7}} testID="room-opening-card">{tasks&&(!data.message||filler)?null:<Text style={p.body} numberOfLines={3}>{data.message||'总控已就位，等待你的任务。'}</Text>}<View style={p.row}><Text style={[p.small,{flex:1}]}>{tasks?'已接入任务台':'房间说明已交给总控'}</Text><Button label={tasks?'查看说明':'查看开场说明'} kind="ghost" size="sm" onPress={()=>setOpen(true)} testID="room-opening-expand"/></View><Sheet nativeModal open={open} title="开场说明与第一句话" onClose={()=>setOpen(false)} narrow={false}><Markdownish text={data.instructions}/>{data.message?<><Text style={p.strong}>第一句话</Text><Markdownish text={data.message}/></>:null}</Sheet></View>;
}
