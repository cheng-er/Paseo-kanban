import {useEffect,useRef,useState} from 'react';
import {AppState} from 'react-native';
import {useCachePartition} from './cache-scope.tsx';
import {createReadTracker,lineReadSeq,markRead,readForeground} from '../shared/core/read-watermark.ts';
const listeners=new Map<string,Set<()=>void>>();
export function useReadSeq(roomId:string,onAnchor:(id:string,y:number)=>void){
 const partition=useCachePartition(),key=JSON.stringify([partition.hostId,partition.version,roomId]),[,render]=useState(0),anchor=useRef(onAnchor);anchor.current=onAnchor;
 const mark=(lineId:string,seq:number)=>{if(markRead(partition,roomId,lineId,seq))listeners.get(key)?.forEach(notify=>notify());};
 const runtime=useRef<{key:string;tracker:ReturnType<typeof createReadTracker>}|null>(null);
 if(runtime.current?.key!==key)runtime.current={key,tracker:createReadTracker(mark,(id,y)=>anchor.current(id,y))};
 useEffect(()=>{const notify=()=>render(n=>n+1),set=listeners.get(key)??new Set<()=>void>();listeners.set(key,set);set.add(notify);return()=>{set.delete(notify);if(!set.size)listeners.delete(key);};},[key]);
 const tracker=runtime.current.tracker;
 return {seqOf:(lineId:string)=>lineReadSeq(partition,roomId,lineId),mark,group:tracker.group,row:tracker.row,retain:tracker.retain,onLayout:(event:any)=>{const {width,height}=event.nativeEvent.layout;tracker.layout(width,height);},onScroll:(event:any)=>{const doc=(globalThis as any).document;if(!readForeground(AppState.currentState,doc?.visibilityState))return;tracker.scroll(event.nativeEvent.contentOffset.y,event.nativeEvent.layoutMeasurement.height);}};
}
