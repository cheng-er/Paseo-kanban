import {Text,View} from 'react-native';
import type {ControllerView} from '../shared/core/controller-view.ts';
import {RoundReceipt} from './round-receipt.tsx';
import {usePalette} from './ui.tsx';

/** 派活记录: what was dispatched and what the system said about it. The panel and the 任务台 page (R06) show the same list. */
export function DispatchHistory({view}:{view:ControllerView}){
 const p=usePalette();
 return <>{view.conversation.filter(e=>e.kind==='dispatch'||e.kind==='system').map(e=><View key={e.seq} style={{gap:5}}><Text style={p.body}>{e.kind==='dispatch'?e.title:e.text}</Text>{e.kind==='dispatch'?e.roundRefs?.map(ref=>{const l=view.lines.find(l=>l.id===ref.lineId),r=l?.rounds.find(r=>r.n===ref.n);return r?<View key={ref.lineId+'-'+ref.n} style={{gap:3}}><Text style={p.small}>{ref.lineId} {l?.title} · 第 {ref.n} 轮</Text><RoundReceipt receipt={r.receipt}/></View>:null;}):null}</View>)}</>;
}
