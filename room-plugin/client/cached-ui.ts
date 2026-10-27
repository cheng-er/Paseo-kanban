import {useEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import {copyJson} from '../shared/core/client-cache.ts';
import {createAnchorTracker} from '../shared/core/scroll-anchor.ts';
import {useCachePartition} from './cache-scope.tsx';
const listeners=new Map<string,Set<()=>void>>();
export function useCachedUi<T>(roomId:string,view:string,field:string,initial:T):[T,Dispatch<SetStateAction<T>>]{
 const partition=useCachePartition(),collection=view==='panel'?partition.panelUi:partition.controllerUi,key=JSON.stringify([partition.hostId,partition.version,roomId,view,field]),slot=collection[roomId+':'+view]??={};
 if(!(field in slot))slot[field]=copyJson(initial);const [,render]=useState(0);
 useEffect(()=>{const notify=()=>render(n=>n+1),set=listeners.get(key)??new Set<()=>void>();listeners.set(key,set);set.add(notify);return()=>{set.delete(notify);if(!set.size)listeners.delete(key);};},[key]);
 return [slot[field],next=>{slot[field]=copyJson(typeof next==='function'?(next as (value:T)=>T)(slot[field]):next);listeners.get(key)?.forEach(f=>f());}];
}
export function useScrollAnchor(roomId:string,view:string,container:string,pinned=false){
 const partition=useCachePartition(),key=JSON.stringify([roomId,view,container]),ref=useRef<any>(null),runtime=useRef<{key:string;tracker:ReturnType<typeof createAnchorTracker>;groups:Map<string,number>;items:Map<string,{group:string;y:number}>}|null>(null);
 if(runtime.current?.key!==key)runtime.current={key,tracker:createAnchorTracker(partition,key,pinned),groups:new Map(),items:new Map()};
 const tracker=runtime.current.tracker;
 const restore=()=>{const target=tracker.restore();if(target){if('end' in target)ref.current?.scrollToEnd({animated:false});else ref.current?.scrollTo({y:target.y,animated:false});}};
 const schedule=()=>{if(typeof requestAnimationFrame==='function')requestAnimationFrame(restore);else setTimeout(restore,0);};
 const grouped=()=>{for(const [id,item]of runtime.current!.items){const top=runtime.current!.groups.get(item.group);if(top!==undefined)tracker.item(id,top+item.y);}schedule();};
 return {ref,onItemLayout:(id:string,y:number)=>{tracker.item(id,y);schedule();},onGroupLayout:(id:string,y:number)=>{runtime.current!.groups.set(id,y);grouped();},onGroupedItemLayout:(group:string,id:string,y:number)=>{runtime.current!.items.set(id,{group,y});grouped();},retainItems:(ids:string[])=>{tracker.retain(ids);const keep=new Set(ids);for(const id of runtime.current!.items.keys())if(!keep.has(id))runtime.current!.items.delete(id);},props:{onLayout:(e:any)=>{tracker.layout(e.nativeEvent.layout.width,e.nativeEvent.layout.height);schedule();},onContentSizeChange:(_width:number,height:number)=>{tracker.content(height);if(tracker.get().pinned){tracker.changed();}schedule();},onScroll:(e:any)=>{const n=e.nativeEvent;tracker.scroll(n.contentOffset.y,n.layoutMeasurement.height,n.contentSize.height);},scrollEventThrottle:16},anchor:tracker.get};
}
