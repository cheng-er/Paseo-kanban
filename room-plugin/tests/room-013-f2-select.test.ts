import * as taskPolicy from '../shared/core/provider-policy.ts';
import * as reworkSessionModule from '../shared/core/rework-session.ts';
import test from 'node:test';import assert from 'node:assert/strict';
import {clientModule,hookRuntime} from './helpers/hook-runtime.ts';
import {newControllerRules} from '../shared/core/controller.ts';

const jsx=(type:any,props:any)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

// F2-m5: the Select control itself must render a real labelled, bordered box.
test('F2-m5 Select renders label, bordered box, value and chevron',async()=>{
 const {react,render}=hookRuntime();
 const combined:any={t:{muted:'m',border:'b',bg:'bg',fg:'f',hover:'h'},open(){},close(){}};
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
 const nodes=flatten(render(()=>(module as any).Select({label:'档位',value:'终验',items:[],testID:'default-review-tier'})));
 const box=nodes.find(n=>n.type==='Pressable'&&n.props?.testID==='default-review-tier');
 assert.ok(box,'a standard select must render a bordered pressable box');
 const style=typeof box.props.style==='function'?box.props.style({pressed:false,hovered:false}):box.props.style;
 assert.equal(style.borderWidth,1,'the box must carry a border');
 assert.ok(nodes.some(n=>n.type==='Text'&&n.props?.children==='档位'),'label on the left');
 assert.ok(nodes.some(n=>n.type==='Text'&&n.props?.children==='终验'),'current value inside the box');
 assert.ok(nodes.some(n=>n.type==='Icon'&&n.props?.name==='ChevronDown'),'chevron on the right');
});

// F2-m5: the rules page (default review tier + remap pickers) must mount the Select control.
test('F2-m5 rules page mounts Select for default review tier and remap pickers',async()=>{
 const {react,render}=hookRuntime();
 const palette:any={t:{muted:'m',border:'b',warnSoft:'w',warn:'w',accent:'a',fg:'f'},row:{},small:{},strong:{},body:{},title:{}};
 const module=clientModule('client/controller-rules.tsx',{'./controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'../shared/core/provider-policy.ts':taskPolicy,
'../shared/core/controller.ts':await import('../shared/core/controller.ts'),  'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Text:'Text',View:'View'},
  '@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'},
  '../shared/core/transport.ts':await import('../shared/core/transport.ts'),
  './api.ts':{useModels:()=>({data:null})},
  './controller-api.ts':{useControllerOptions:()=>({data:null})},
  './session-preferences.tsx':{SessionPreferencesForm:'SessionPreferencesForm'},
  './cfg-sheet.tsx':{SessionConfigSheet:'SessionConfigSheet',cfgLine:()=>''},
  './ui.tsx':{Button:'Button',Check:'Check',Field:'Field',Select:'Select',Tile:'Tile',usePalette:()=>palette},
 });
 const rules=newControllerRules();
 rules.temporary=[{id:'r1',kind:'remap',enabled:true,name:'改派',since:'2026-01-01',text:'',from:'标准',to:'照做'}];
 const view:any={rules,closed:false,baseSeq:1,significantSeq:1};
 const nodes=flatten(render(()=>(module as any).ControllerRulesPage({view,catalog:undefined,busy:false,error:null,onSave:async()=>true,onBack(){}})));
 const review=nodes.find(n=>n.type==='Select'&&n.props?.testID==='default-review-tier');
 assert.ok(review,'default review tier must use the standard select');
 assert.equal(review.props.label,'档位');
 // F4: the box shows the tier's own name (the same text as its option), not the stored alias.
 const reviewTier=rules.tiers.find(t=>t.name==='终验'||t.alias==='终验')!;assert.equal(review.props.value,reviewTier.name);assert.ok(review.props.items.some((i:any)=>i.label===review.props.value));
 const remaps=nodes.filter(n=>n.type==='Select'&&n.props?.items?.some((i:any)=>String(i.id).startsWith('remap-0-')));
 assert.equal(remaps.length,2,'remap must expose 从/到 selects');
 assert.ok(remaps.some(n=>n.props.label==='从'&&n.props.value==='标准')&&remaps.some(n=>n.props.label==='到'&&n.props.value==='照做'));
});

// F2-m5: the phone rework sheet (RoundChoice) must use the same Select control.
test('F2-m5 round choice mounts Select for tier and model',async()=>{
 const {react,render}=hookRuntime();
 const palette:any={t:{muted:'m',border:'b',warn:'w'},row:{},small:{}};
 const module=clientModule('client/round-choice.tsx',{'../shared/core/rework-session.ts':reworkSessionModule,
  'react':{...react,useMemo:(fn:any)=>fn(),useCallback:(fn:any)=>fn},
  'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Text:'Text',View:'View'},
  '../shared/core/controller.ts':await import('../shared/core/controller.ts'),
  '../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),
  './api.ts':{useModels:()=>({data:{models:[]}})},
  './controller-api.ts':{useControllerOptions:()=>({data:{}})},
  './ui.tsx':{Select:'Select',usePalette:()=>palette},'./cfg-sheet.tsx':{cfgLine:()=>'cfg'},
 });
 const view:any={rules:newControllerRules(),lines:[{id:'L1',current:{requestedTier:'标准',role:'implementation'},rounds:[{requestedTier:'标准',role:'implementation'}]}]};
 const nodes=flatten(render(()=>(module as any).RoundChoice({view,lineId:'L1',tier:'',model:'',onTier(){},onModel(){}})));
 assert.ok(nodes.some(n=>n.type==='Select'&&n.props?.testID==='round-choice-tier'&&n.props?.label==='档位'));
 assert.ok(nodes.some(n=>n.type==='Select'&&n.props?.testID==='round-choice-model'&&n.props?.label==='模型'));
});
