import type {TierRule} from './controller.ts';
import {thinkingLabel} from './models.ts';
import {providerDisplayName} from './provider-policy.ts';
export interface DispatchReceipt extends Record<string,unknown> {
 callerChecked?:boolean|null;
 remapChain?:{ruleId:string;from:string;to:string}[];
 requested:{tier:string;model:string|null;config:TierRule|null};effective:TierRule;
 actual:null|{provider:string;model:string|null;thinking:string|null;mode:string|null;fast:boolean|null;terminal:boolean;terminalSource:string;verified:'已核实';fastStatus:'已核实'|'未知';terminalStatus:'未核对';displayName:string};
 session:'原会话'|'新会话'|'尚未决定';commandId:string|null;
}
export function receiptLabel(receipt:DispatchReceipt|null|undefined):string {return receipt?.actual?receipt.actual.displayName+' · '+receipt.session:'实际模型未知';}

/** Frozen receipt facts, independent of the current model directory. */
/** F5: model display names from the current model directory; the frozen ids stay the fallback. */
export type ModelNameOf=(provider:string,model:string)=>string|null;
export function receiptFacts(receipt:DispatchReceipt|null|undefined,modelName:ModelNameOf=()=>null):string[]{
 if(!receipt)return ['实际模型未知 · 尚未取得派出回执'];
 const requested=receipt.requested,actual=receipt.actual;
 const named=(provider:string|undefined,model:string|null|undefined)=>model?(provider&&modelName(provider,model))||model:null;
 // F4-I4: a model chosen by hand is shown with the tier alias, not the tier's full name (which names another model).
 const tier=requested.model&&requested.config?.alias&&requested.tier!==requested.config.alias&&requested.tier.endsWith(' · '+requested.config.alias)?requested.config.alias:requested.tier;
 const reqProvider=requested.config?.provider??receipt.effective.provider;
 return ['请求：'+tier+' · '+(named(reqProvider,requested.model??requested.config?.model)??'档位默认'),
  '生效：'+receipt.effective.name+' · '+providerDisplayName(receipt.effective.provider)+' · '+(named(receipt.effective.provider,receipt.effective.model)??'默认模型')+' · 思考 '+(receipt.effective.thinking?thinkingLabel(receipt.effective.thinking):'默认')+(receipt.remapChain?.length?' · 临时替换 '+receipt.remapChain.map(h=>h.from+' → '+h.to).join(' → '):''),
  '实际：'+(actual?.displayName??'模型未知')+' · '+receipt.session+' · '+(receipt.callerChecked===true?'调用方已核对':receipt.callerChecked===false?'调用方未核对':'调用方未取得核对结果')];
}
