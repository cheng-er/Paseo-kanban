import type {PluginTimelineItemProps} from '@getpaseo/plugin/client';
import {Icon} from '@getpaseo/plugin/client/react-native';
import {useState} from 'react';import {Pressable,Text,View} from 'react-native';
import {notificationLine,type NotificationDisplay} from '../shared/core/notification-display.ts';
import {Markdownish,PaletteProvider,Sheet,fmtTime,usePalette,type PressState} from './ui.tsx';
export function NotificationCard(props:PluginTimelineItemProps<NotificationDisplay>){return <PaletteProvider theme={props.theme} narrow={props.layout.compact}><NotificationBody data={props.item.data} at={props.timestamp}/></PaletteProvider>;}
/**
 * v4.1 .divider: a notice handed to the controller is a quiet one-line divider in the conversation
 * (「L1 回报已核对 · …」between two hairlines); pressing it opens the full text the controller got.
 */
function NotificationBody({data,at}:{data:NotificationDisplay;at?:Date}){
 const p=usePalette(),[open,setOpen]=useState(false);
 const ms=at?new Date(at).getTime():NaN,line=notificationLine(data,Number.isNaN(ms)?'':fmtTime(new Date(ms).toISOString()));
 return <View testID="room-notification-card">
  <Pressable accessibilityRole="button" accessibilityLabel={data.title} accessibilityHint="查看通知全文" onPress={()=>setOpen(true)} testID="room-notification-expand"
   style={state=>({flexDirection:'row',alignItems:'center',gap:10,paddingVertical:4,opacity:(state as PressState).pressed?0.7:1})}>
   {state=>{const hovered=!!(state as PressState).hovered;return <>
    <View style={{flex:1,minWidth:16,height:1,backgroundColor:p.t.hairline}}/>
    <View style={{flexDirection:'row',alignItems:'center',gap:6,flexShrink:1,maxWidth:'82%'}}>
     <Icon name="Bell" size={13} color={p.t.faint}/>
     <Text style={{fontSize:13,lineHeight:18,color:hovered?p.t.fg2:p.t.faint,flexShrink:1}} numberOfLines={1}>{line}</Text>
    </View>
    <View style={{flex:1,minWidth:16,height:1,backgroundColor:p.t.hairline}}/>
   </>;}}
  </Pressable>
  <Sheet nativeModal open={open} title={data.title} onClose={()=>setOpen(false)} narrow={false}><Markdownish text={data.fullText}/></Sheet>
 </View>;
}
