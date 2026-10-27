import {setAnchor,type CachePartition} from './client-cache.ts';
export function createAnchorTracker(partition:CachePartition,key:string,initialPinned=false){
 const positions=new Map<string,number>();let width=0,height=0,contentHeight=0,restoring=true;
 const saved=()=>partition.anchors[key]??{itemId:null,offset:0,pinned:initialPinned};
 return {
  item(id:string,y:number){if(Number.isFinite(y))positions.set(id,y);},
  retain(ids:string[]){const loaded=new Set(ids);for(const id of positions.keys())if(!loaded.has(id))positions.delete(id);},
  layout(w:number,h:number){width=w;height=h;},content(h:number){contentHeight=h;},
  restore(){if(!restoring||width<=0||height<=0||contentHeight<=0)return null;const anchor=saved();if(anchor.pinned){restoring=false;return {end:true as const};}if(anchor.itemId&&!positions.has(anchor.itemId))return null;restoring=false;return {y:Math.max(0,(anchor.itemId?positions.get(anchor.itemId)!:0)+anchor.offset)};},
  scroll(y:number,viewport:number,content:number){if(restoring)return;const first=[...positions.entries()].filter(([,top])=>top<=y).sort((a,b)=>b[1]-a[1])[0];setAnchor(partition,key,{itemId:first?.[0]??null,offset:first?y-first[1]:y,pinned:content-y-viewport<48});},
  changed(){restoring=true;},get:saved,
 };
}
