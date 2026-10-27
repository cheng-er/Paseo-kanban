import {Text,View} from 'react-native';
import {Button,BusinessGate,usePalette} from './ui.tsx';
import type {RetainedRequest} from '../shared/core/client-cache.ts';
export function RequestStatus({actions,canRetry}:{actions:{unconfirmed:RetainedRequest|null;pending:boolean;recover(retry?:boolean):Promise<boolean>};canRetry:()=>boolean}){
 const p=usePalette(),request=actions.unconfirmed;if(!request)return null;
 return <BusinessGate disabled={false}><View style={{padding:10,gap:8,borderRadius:8,borderWidth:1,borderColor:p.t.warnLine,backgroundColor:p.t.warnSoft}} testID="room-unconfirmed"><Text style={p.small}>{request.error??'正在发送'} · 原请求编号 {request.id}</Text><View style={[p.row,{flexWrap:'wrap'}]}><Button label={actions.pending?'发送中…':'查询原请求结果'} disabled={!!actions.pending} kind="ghost" onPress={()=>void actions.recover()}/>{request.phase==='unconfirmed'&&request.status&&request.status!=='in-progress'?<Button label={actions.pending?'发送中…':'沿原编号重试'} disabled={!canRetry()||!!actions.pending} onPress={()=>{if(canRetry())void actions.recover(true);}}/>:null}</View></View></BusinessGate>;
}
