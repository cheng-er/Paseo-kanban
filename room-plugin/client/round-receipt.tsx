import {Text,View} from 'react-native';
import type {DispatchReceipt} from '../shared/core/dispatch-receipt.ts';
import {receiptFacts} from '../shared/core/dispatch-receipt.ts';
import {useModels} from './api.ts';
import {usePalette} from './ui.tsx';
// F5: receipts read like the rules table — model display names and Chinese thinking strengths.
export function RoundReceipt({receipt}:{receipt:DispatchReceipt|null|undefined}){
 const p=usePalette(),effective=receipt?.effective.provider??null,requested=receipt?.requested.config?.provider??effective;
 const lists=[useModels(effective).data,useModels(requested).data];
 const name=(provider:string,model:string)=>provider===effective||provider===requested?lists[provider===effective?0:1]?.models.find(m=>m.id===model)?.name??null:null;
 return <View style={{gap:3}} testID="round-receipt">{receiptFacts(receipt,name).map((text,index)=><Text key={index} style={p.small}>{text}</Text>)}</View>;
}
