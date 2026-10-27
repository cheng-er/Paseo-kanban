import * as taskColors from '../client/task-colors.ts';
import {fmtSpan} from '../shared/core/tasks.ts';
import * as reworkSessionModule from '../shared/core/rework-session.ts';
import test from 'node:test';import assert from 'node:assert/strict';import {URL} from 'node:url';
import {clientModule,hookRuntime} from './helpers/hook-runtime.ts';
import {rejectBatch} from '../shared/core/reject-batch.ts';

const jsx=(type:any,props:any)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

async function uiModule(){const {react,render}=hookRuntime();
 const combined:any={t:{muted:'m',border:'b',bg:'bg',fg:'f',hover:'h',danger:'#d33',accent:'#00f',accentFg:'#fff',faint:'fa',surface2:'s2'},open(){},close(){}};
 const module=clientModule('client/ui.tsx',{
  'react':{...react,createContext:(d:any)=>({d,Provider:'CtxProvider'}),useContext:(ctx:any)=>ctx.d===false?false:combined,useMemo:(fn:any)=>fn()},
  'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Image:'Image',Keyboard:{dismiss(){}},Platform:{OS:'windows',select:(o:any)=>o.default??o.windows},Pressable:'Pressable',Text:'Text',View:'View'},
  '@getpaseo/plugin/client':{},
  '@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal:'Modal',ScrollView:'ScrollView',TextInput:'TextInput'},
  './back.ts':{useBackClose(){}},
  './popover-place.ts':await import('../client/popover-place.ts'),
  './provider-png.ts':{PROVIDER_PNG:{}},
  '../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),
  './seg-key.ts':await import('../client/seg-key.ts'),
  './cache-scope.tsx':{CacheScopeProvider:'Provider',useOptionalCachePartition:()=>null},
 });
 return {module,render};
}

// F2-m7: a danger action must render as a filled danger button, not a bare red link.
test('F2-m7 danger button renders filled, not bare red text',async()=>{
 const {module,render}=await uiModule();
 const nodes=flatten(render(()=>(module as any).Button({label:'确认重启总控',kind:'danger',onPress(){},testID:'danger'})));
 const box=nodes.find(n=>n.type==='Pressable'&&n.props?.testID==='danger');
 assert.ok(box);
 const raw=box.props.style({pressed:false,hovered:false});
 const style=Array.isArray(raw)?Object.assign({},...raw.filter(Boolean)):raw;
 assert.equal(style.backgroundColor,'#d33','danger button must be filled with the danger colour');
 const label=nodes.find(n=>n.type==='Text'&&n.props?.children==='确认重启总控');
 assert.equal(label.props.style.color,'#ffffff','label must be readable on the danger fill');
});

// F2-m7: Markdownish must strip ** markers inside the preview line mode used by the card.
test('F2-m7 markdown preview strips ** markers',async()=>{
 const {module,render}=await uiModule();
 const nodes=flatten(render(()=>(module as any).Markdownish({text:'**写好了** hello2.txt',lines:2})));
 const text=nodes.find(n=>n.type==='Text');
 assert.ok(text);const rendered=String(text.props.children);
 assert.ok(!rendered.includes('**'),'raw ** markers must not reach the card');
 assert.ok(rendered.includes('写好了'),'text content survives');
});

// F2-m7: the delivery card body routes its text through Markdownish.
test('F2-m7 delivery card body renders through Markdownish',async()=>{
 const ui:any={usePalette:()=>({t:{muted:'m',border:'b',warnLine:'w',warnSoft:'w',warn:'w',info:'i',danger:'d',fg:'f'},row:{},small:{},strong:{},faint:{},body:{},mono:{}})};
 for(const type of ['BusinessGate','Button','Field','Markdownish','MenuButton','PaletteProvider','Pill','Sheet','Tile'])ui[type]=type;
 const fs=await import('node:fs'),vm=await import('node:vm'),{createRequire}=await import('node:module');
 const ts=createRequire(import.meta.url)('typescript');
 const source=fs.readFileSync(new URL('../client/room-card.tsx',import.meta.url),'utf8')+'\nexport {CardBody};';
 const exports:any={};
 const imports:any={
  '../shared/core/tasks.ts':{fmtSpan},'../shared/core/reject-batch.ts':{rejectBatch},'./round-choice.tsx':{RoundChoice:'RoundChoice'},'./boundary.tsx':{Boundary:'Boundary'},'../shared/core/rework-session.ts':reworkSessionModule,'./round-receipt.tsx':{RoundReceipt:'RoundReceipt'},'./request-status.tsx':{RequestStatus:'RequestStatus'},
  'react':{useState:(v:any)=>[v,()=>{}],useRef:(v:any)=>({current:v})},'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{Icon:'Icon'},
  '../shared/core/room-cards.ts':{readRoomCard:(d:any)=>d},'../shared/core/delivery-next.ts':{canDeliveryNext:()=>false},'../shared/core/card-time.ts':{cardRecordedTime:()=>'00:00'},
  './controller-api.ts':{useControllerActions:()=>({run:async()=>true,requests:[]})},'./panel-target.ts':{},'./ui.tsx':ui,
  '../shared/core/controller-presentation.ts':{},'./verified-room.ts':{},'./task-model.tsx':{},'./controller-banner.tsx':{ControllerBanner:'ControllerBanner'},'./connection-banner.tsx':{ConnectionBanner:'ConnectionBanner'},'./tick.ts':{useSecondTick:()=>0},'./card.tsx':{Card:'Card',CardBody:'CardBody',CardHead:'CardHead',CardFoot:'CardFoot',MetaRow:'MetaRow',DetailGrid:'DetailGrid',DeviationNote:'DeviationNote'},'./dispatch-steps.tsx':{CardIcon:'CardIcon',DispatchSteps:'DispatchSteps',gitFactsShortText:()=>''},'./question-content.tsx':{questionContent:()=>null},'./dispatch-detail.tsx':{DispatchDetail:'DispatchDetail'},'./check-badge.tsx':{ChecksBadge:'ChecksBadge'},'../shared/core/dispatch-ui.ts':{fmtWait:()=>'0:00',actionText:(a:string)=>a},
 };
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText,{exports,require:(name:string)=>{if(name==='./task-colors.ts')return taskColors;if(!(name in imports))throw Error('Unmocked '+name);return imports[name];}});
 const view={pending:[],lines:[],closed:false,health:{ready:true},controller:{agentId:'a',pendingCount:0},paused:false};
 const nodes=flatten(exports.CardBody({data:{type:'delivery',roomId:'r',title:'交付',text:'**核对通过** · 4/4',lineId:'L1',round:1,passed:4,total:4,occurredAt:'t'},host:{id:'h'},agentId:'a',layout:{compact:false},verified:{stale:false,view,connectionMessage:null,isFresh:()=>true,refresh:async()=>{}},client:{openPanel(){}}}));
 assert.ok(nodes.some(n=>n.type==='Markdownish'&&n.props?.text==='**核对通过** · 4/4'),'delivery text must go through Markdownish');
 assert.ok(!nodes.some(n=>n.type==='Text'&&n.props?.children==='**核对通过** · 4/4'),'raw markdown must not render as plain text');
});
