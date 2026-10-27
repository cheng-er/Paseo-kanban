import {Text,View} from 'react-native';
import type {ControllerView} from '../shared/core/controller-view.ts';
import {resolveTier} from '../shared/core/controller.ts';
import type {TierRule} from '../shared/core/controller.ts';
import {blockedGrokModel,providerChoice,DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';
import {useModels} from './api.ts';
import {useControllerOptions} from './controller-api.ts';
import {Select,usePalette} from './ui.tsx';
import {cfgLine} from './cfg-sheet.tsx';
import {reworkNewSession,reworkIdleTooLong,type ReworkSession} from '../shared/core/rework-session.ts';
export function RoundChoice({view,lineId,restart=false,tier,model,onTier,onModel,session=null,onSession}:{view:ControllerView;lineId:string|null;restart?:boolean;tier:string;model:string;onTier:(v:string)=>void;onModel:(v:string)=>void;session?:ReworkSession;onSession?:(v:ReworkSession)=>void}){
 const p=usePalette(),line=view.lines.find(l=>l.id===lineId),original=restart?line?.current:line?.rounds.filter(r=>r.role==='implementation').at(-1),role=restart?original?.role??'implementation':'implementation';
 const requested=tier||original?.requestedTier||'';let resolved:TierRule|null=null,resolutionError:string|null=null;
 try{resolved=resolveTier(view.rules,requested,role);}catch(error){resolutionError='档位无法核对：'+(error instanceof Error?error.message:String(error));}
 const models=useModels(resolved?.provider??null),options=useControllerOptions();
 const available=resolved?providerChoice(resolved.provider,'task',options.data?.availability??DEFAULT_PROVIDER_POLICY):null;
 const select=(label:string,value:string,items:import('./ui.tsx').MenuItem[],testID:string)=><Select label={label} value={value} items={items} testID={testID}/>;
 return <View style={{gap:10}}>{select('档位',tier||(role==='review'?'沿用本轮终验档位':'沿用本轮实施档位'),view.rules.tiers.map(t=>({id:t.name,label:t.name,disabled:t.provider==='grok',onPress:()=>{onTier(t.name);onModel('');}})),'round-choice-tier')}{select('模型',model?models.data?.models.find(m=>m.id===model)?.name??model:'沿用档位模型',[{id:'follow',label:'沿用档位模型',onPress:()=>onModel('')},...(models.data?.models??[]).map(m=>({id:m.id,label:m.name,disabled:available?.enabled===false||blockedGrokModel(m.id)||blockedGrokModel(m.name),onPress:()=>onModel(m.id)}))],'round-choice-model')}{!restart&&onSession&&original?(()=>{const fresh=reworkNewSession(view,lineId,session),idle=reworkIdleTooLong(view,original);return <>{select('会话',fresh?'新会话':`沿用第 ${original.n} 轮的会话`,[{id:'new',label:'新会话',checked:fresh,onPress:()=>onSession(true)},{id:'reuse',label:`沿用第 ${original.n} 轮的会话`,checked:!fresh,disabled:!original.agentId,onPress:()=>onSession(false)}],'round-choice-session')}{session===null&&fresh&&original.agentId&&idle?<Text style={p.small} testID="round-choice-session-hint">{`原会话已闲置超过 ${Math.round(view.rules.policies.reworkIdleMs/60000)} 分钟，默认开新会话。`}</Text>:null}</>;})():null}{resolved?<Text style={p.small} testID="round-choice-config">{'这一轮：'+cfgLine(models.data,{model:model||resolved.model||null,thinking:resolved.thinking??null,mode:resolved.mode??null},options.data?.capabilities,resolved.provider)}</Text>:null}{resolutionError?<Text style={[p.small,{color:p.t.warn}]}>{resolutionError}</Text>:null}{models.isLoading?<Text style={p.small}>正在取得模型清单…</Text>:null}{models.error||models.data?.error?<Text style={[p.small,{color:p.t.warn}]}>模型清单未取得；派出前仍须核对配置。</Text>:null}{available?.enabled===false?<Text style={[p.small,{color:p.t.warn}]}>{available.reason}</Text>:null}</View>;
}
