import * as taskPolicy from '../shared/core/provider-policy.ts';
import test from 'node:test';import assert from 'node:assert/strict';
import {clientModule,hookRuntime} from './helpers/hook-runtime.ts';

const jsx=(type:any,props:any)=>({type,props});
function flatten(tree:any){const out:any[]=[];function walk(n:any){if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);}walk(tree);return out;}

async function popoverHost(){
 const {react,render}=hookRuntime();
 const palette:any={t:{muted:'m',border:'b',bg:'bg',fg:'f',hover:'h',scrim:'s'},row:{},small:{},body:{},strong:{},title:{}};
 const module:any=clientModule('client/ui.tsx',{
  'react':{...react,createContext:(d:any)=>({d,Provider:'CtxProvider'}),useContext:(ctx:any)=>ctx.d===false?false:palette,useMemo:(fn:any)=>fn()},
  'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Image:'Image',Keyboard:{dismiss(){},addListener:()=>({remove(){}})},Platform:{OS:'web',select:(o:any)=>o.web??o.default},Pressable:'Pressable',Text:'Text',View:'View'},
  '@getpaseo/plugin/client':{},
  '@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal:'Modal',ScrollView:'ScrollView',TextInput:'TextInput'},
  './back.ts':{useBackClose(){}},
  './popover-place.ts':await import('../client/popover-place.ts'),
  './provider-png.ts':{PROVIDER_PNG:{}},
  '../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),
  './seg-key.ts':await import('../client/seg-key.ts'),
  './cache-scope.tsx':{CacheScopeProvider:'Provider',useOptionalCachePartition:()=>null},
 });
 const draw=()=>render(()=>module.PopoverHost({children:'dialog body'}));
 let tree=draw();
 const root=()=>flatten(tree).find(n=>n.type==='View'&&n.props?.ref&&n.props?.onLayout);
 const ctx=()=>flatten(tree).find(n=>n.type==='CtxProvider')!.props.value;
 root().props.ref.current={measureInWindow:(cb:any)=>cb(0,0,600,320)};
 const layout=(width:number,height:number)=>{root().props.onLayout({nativeEvent:{layout:{x:0,y:0,width,height}}});tree=draw();};
 const open=()=>{let picked:string|null=null;ctx().open({measureInWindow:(cb:any)=>cb(40,60,300,34)},'left',220,(close:()=>void)=>module.MenuList({items:[{id:'a',label:'照做',onPress:()=>{picked='照做';}}],close}));tree=draw();return ()=>picked;};
 const menu=()=>flatten(tree).find(n=>n.props?.testID==='popover');
 return {module,layout,open,menu,draw:()=>{tree=draw();return tree;},tree:()=>tree};
}

test('F4-N1 a menu opened in a scrolling dialog survives the scrollbar it causes, and an item can be chosen',async()=>{
 const h=await popoverHost();
 h.layout(600,320);
 const picked=h.open();
 assert.ok(h.menu(),'menu mounted after open');
 // Paseo's desktop Modal scrolls once the menu overflows it: a 15 px scrollbar narrows the host.
 h.layout(585,320);
 assert.ok(h.menu(),'the scrollbar that the open menu causes must not close it');
 const item=flatten(h.menu()).find((n:any)=>n.props?.testID==='menu-a'||n.props?.accessibilityLabel==='照做'||(n.type==='Pressable'&&typeof n.props?.onPress==='function'&&flatten(n).some((c:any)=>c.props?.children==='照做')));
 assert.ok(item,'menu item rendered');item.props.onPress();h.draw();
 assert.equal(picked(),'照做');assert.equal(h.menu(),undefined,'choosing an item closes the menu');
});

test('F4-N1 a real resize still closes an open menu (its anchor moved)',async()=>{
 const h=await popoverHost();
 h.layout(600,320);h.open();assert.ok(h.menu());
 h.layout(600,260);assert.equal(h.menu(),undefined,'height change (keyboard, rotation) closes');
 h.open();assert.ok(h.menu());
 h.layout(420,260);assert.equal(h.menu(),undefined,'a large width change (pane resize) closes');
});

test('F4-N1 popoverSurvivesResize tolerates only scrollbar-sized width changes',async()=>{
 const {module}=await popoverHost();
 assert.equal(module.popoverSurvivesResize({w:600,h:320},{w:585,h:320}),true);
 assert.equal(module.popoverSurvivesResize({w:600,h:320},{w:600,h:320}),true);
 assert.equal(module.popoverSurvivesResize({w:600,h:320},{w:560,h:320}),false);
 assert.equal(module.popoverSurvivesResize({w:600,h:320},{w:600,h:300}),false);
});

test('F4-phone a select menu hangs from the box, as wide as the box, and checks the chosen entry',async()=>{
 const h=await popoverHost();
 h.layout(600,320);
 const ctx=flatten(h.tree()).find(n=>n.type==='CtxProvider')!.props.value;
 ctx.open({measureInWindow:(cb:any)=>cb(80,60,300,34)},'left','anchor',(close:()=>void)=>h.module.MenuList({items:[{id:'a',label:'照做',onPress(){}},{id:'b',label:'终验',checked:true,onPress(){}}],close}));
 h.draw();
 const sized=flatten(h.menu()).find((n:any)=>n.type==='View'&&typeof n.props?.onLayout==='function');
 sized.props.onLayout({nativeEvent:{layout:{height:80}}});h.draw();
 const menu=h.menu()!;
 assert.equal(menu.props.style.width,300,'menu is exactly as wide as the select box');
 assert.equal(menu.props.style.left,80,'menu starts at the box, not at the label');
 const row=(id:string)=>flatten(h.menu()).find((n:any)=>n.props?.testID===id);
 const checks=(id:string)=>flatten(row(id).props.children).filter((n:any)=>n.type==='Icon'&&n.props.name==='Check').length;
 assert.deepEqual([checks('menu-a'),checks('menu-b')],[0,1],'only the chosen entry carries a check');
});

test('F4-phone Select anchors on the box (not the label) and marks the entry whose name the box shows',async()=>{
 const h=await popoverHost();
 let opened:any=null;
 const {react,render}=hookRuntime();
 const palette:any={t:{muted:'m',border:'b',bg:'bg',fg:'f',hover:'h'},row:{},small:{},body:{}};
 const ui:any=clientModule('client/ui.tsx',{
  'react':{...react,createContext:(d:any)=>({d,Provider:'CtxProvider'}),useContext:(ctx:any)=>ctx.d===false?false:{...palette,open:(...a:any[])=>{opened=a;},close(){}},useMemo:(fn:any)=>fn()},
  'react/jsx-runtime':{jsx,jsxs:jsx},
  'react-native':{Image:'Image',Keyboard:{dismiss(){},addListener:()=>({remove(){}})},Platform:{OS:'android',select:(o:any)=>o.android??o.default},Pressable:'Pressable',Text:'Text',View:'View'},
  '@getpaseo/plugin/client':{},
  '@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal:'Modal',ScrollView:'ScrollView',TextInput:'TextInput'},
  './back.ts':{useBackClose(){}},'./popover-place.ts':await import('../client/popover-place.ts'),'./provider-png.ts':{PROVIDER_PNG:{}},
  '../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),'./seg-key.ts':await import('../client/seg-key.ts'),
  './cache-scope.tsx':{CacheScopeProvider:'Provider',useOptionalCachePartition:()=>null},
 });
 void h;
 const tree=render(()=>ui.Select({label:'档位',value:'Opus 5.5 · 终验',items:[{id:'a',label:'Haiku · 照做',onPress(){}},{id:'b',label:'Opus 5.5 · 终验',onPress(){}}],testID:'sel'}));
 const nodes=flatten(tree),anchorView=nodes.find(n=>n.type==='View'&&n.props?.ref);
 assert.ok(anchorView,'an anchor view exists');
 assert.ok(!flatten(anchorView.props.children).some((n:any)=>n.type==='Text'&&n.props.children==='档位'),'the label is outside the anchor');
 nodes.find(n=>n.props?.testID==='sel')!.props.onPress();
 assert.ok(opened,'menu opened');assert.equal(opened[2],'anchor');
 const list=opened[3](()=>{});
 assert.deepEqual(list.props.items.map((i:any)=>!!i.checked),[false,true]);
});

test('F4-phone rules table tier cards use display names for model, thinking and mode, never raw ids',async()=>{
 const {react,render}=hookRuntime();
 const palette:any={t:{muted:'m',border:'b',accent:'a',fg:'f'},row:{},small:{},strong:{},body:{},title:{}};
 const ui={Button:'Button',Check:'Check',Field:'Field',Select:'Select',Seg:'Seg',Sheet:'Sheet',Tile:'Tile',usePalette:()=>palette};
 const cfg:any=clientModule('client/cfg-sheet.tsx',{'../shared/core/mode-names.ts':await import('../shared/core/mode-names.ts'),'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'@getpaseo/plugin/client/react-native':{Icon:'Icon'},'react-native':{Pressable:'Pressable',Text:'Text',View:'View'},'./api.ts':{useModels:()=>({data:null})},'./controller-api.ts':{useControllerOptions:()=>({data:null})},'../shared/core/provider-policy.ts':await import('../shared/core/provider-policy.ts'),'../shared/core/templates.ts':await import('../shared/core/templates.ts'),'./ui.tsx':ui});
 const list={models:[{id:'claude-haiku-5-5',name:'Haiku 5.5',note:null,thinking:[{id:'low',label:'低'}],defaultThinking:'low'}],defaultModel:'claude-haiku-5-5',fetchedAt:'',error:null};
 const caps:any={version:1,userConfig:{},providers:{claude:{label:'Claude',aliases:[]},devin:{label:'Devin',aliases:[]}},entries:[{provider:'claude',mode:'bypassPermissions',label:'Claude · Bypass'},{provider:'devin',mode:'bypass',label:'Devin · Bypass Permissions'}]};
 const rules:any=clientModule('client/controller-rules.tsx',{'./controller-settings.tsx':{TaskSettingsLink:'TaskSettingsLink'},'../shared/core/provider-policy.ts':taskPolicy,'../shared/core/controller.ts':await import('../shared/core/controller.ts'),'react':react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'},'../shared/core/transport.ts':await import('../shared/core/transport.ts'),'./api.ts':{useModels:()=>({data:list})},'./controller-api.ts':{useControllerOptions:()=>({data:null})},'./session-preferences.tsx':{SessionPreferencesForm:'SessionPreferencesForm'},'./cfg-sheet.tsx':cfg,'./ui.tsx':ui});
 const text=String(flatten(render(()=>rules.TierConfigLine({tier:{name:'便宜Haiku · 照做',provider:'claude',model:'claude-haiku-5-5',thinking:'low',mode:'bypassPermissions'},caps}))).find((n:any)=>n.type==='Text').props.children);
 assert.equal(text,'Haiku 5.5 · 思考 低 · 跳过授权');
 assert.doesNotMatch(text,/claude-haiku-5-5|bypassPermissions|low/);
 assert.equal(cfg.modeNameOf(caps,'devin','bypass'),'跳过授权','Devin\'s bypass reads the same as Claude\'s bypassPermissions');
});
