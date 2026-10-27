import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';import {until} from './helpers/fake.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';import {roomCards} from '../shared/core/room-cards.ts';
import {miniReact,loadSource,PORTAL} from './helpers/mini-react.ts';

// F5-N3: the delivery card's 返工 sheet is rendered for real (ui.tsx, round-choice.tsx, cfg-sheet.tsx and
// room-card.tsx all run); the host gives no context of its own and its native sheet drops every context.
const models={models:[{id:'claude-haiku-5-5',name:'Haiku 5.5',note:null,thinking:[{id:'low',label:'低'}],defaultThinking:'low'}],defaultModel:'claude-haiku-5-5',fetchedAt:'',error:null};
const theme={colors:new Proxy({},{get:(_t,k)=>k==='foreground'?'#111111':'#ffffff'})};

function host(os:'web'|'android',mr:ReturnType<typeof miniReact>){
 function Modal(props:any){return {type:'NativeModal',props:{title:props.title,onOpenChange:props.onOpenChange,children:{type:PORTAL,props:{children:props.children}}}};}
 (Modal as any).Content=function ModalContent(props:any){return {type:'ModalContent',props:{children:props.children}};};
 return {
  'react':mr.react,'react/jsx-runtime':mr.jsxRuntime,
  'react-native':{Text:'Text',View:'View',Pressable:'Pressable',Image:'Image',Platform:{OS:os,select:(o:any)=>o[os]??o.default},Keyboard:{metrics:()=>null,addListener:()=>({remove(){}}),dismiss(){}},BackHandler:{addEventListener:()=>({remove(){}})},useWindowDimensions:()=>({width:400,height:800})},
  '@getpaseo/plugin/client/react-native':{Icon:'Icon',Modal,ScrollView:'ScrollView',TextInput:'TextInput'},
 };
}

async function deliveredRoom(){
 const f=await controllerFixture();
 const room=await f.service.create(f.spec);await f.service.dispatch(room,{title:'delivery',tier:'照做',brief:f.brief,workdir:f.copy});
 const line=room.state.controller!.lines[0];await until(()=>!!line.rounds[0].agentId&&f.fake.agents.get(line.rounds[0].agentId!)!.status==='idle');
 room.append({event:'round_checked',line_id:line.id,round:1,checks:[{name:'fact',status:'passed',detail:'verified'}],verdict:null,result_path:f.copy+'/DELIVERY.md',report:'report',elapsed_ms:0});
 const view=buildControllerView(room.state,room.events,undefined,f.service.health());
 const card=roomCards(room.state,room.events).find(c=>c.data.type==='delivery')!;
 return {f,room,view,card};
}

function mountCard(os:'web'|'android',view:any,card:any,extra:Record<string,unknown>={}){
 const mr=miniReact(),calls:any[]=[];
 const actions={isWritable:()=>true,pending:false,error:null,message:null,requests:[],lastSeq:()=>view.baseSeq,dismissError(){},run:async(...a:any[])=>{calls.push(a);return true;}};
 const verified={view,stale:false,connectionMessage:null,connectionSeen:false,isFresh:()=>true,refresh:async()=>{}};
 const mod=loadSource('client/room-card.tsx',host(os,mr),{
  'client/rpc.ts':{useRpc:()=>async()=>{throw Error('Unexpected derived retry');}},'shared/contracts.ts':{retryDerivedRpc:{}},
  'client/api.ts':{useModels:()=>({data:models})},
  'client/controller-api.ts':{useControllerActions:()=>actions,useControllerOptions:()=>({data:null})},
  'client/verified-room.ts':{useVerifiedRoom:()=>verified},
  'client/panel-target.ts':{requestPanelLine(){}},
  'client/provider-png.ts':{PROVIDER_PNG:{}},
  ...extra,
 });
 const props={item:{data:card.data},host:{id:'h'},agentId:view.controller.agentId,workspaceId:'w',layout:{compact:os==='android'},theme,client:{openPanel(){}}};
 mr.render({type:mod.RoomCard,props});
 const find=(pred:(n:any)=>boolean)=>mr.nodes().find(pred);
 const button=(label:string)=>find(n=>n.name==='Button'&&n.props.label===label);
 const press=(n:any)=>{assert.ok(n,'pressable exists');n.props.onPress();mr.render();};
 const host_=(testID:string)=>find(n=>typeof n.type==='string'&&n.props?.testID===testID);
 return {mr,calls,find,button,press,host:host_};
}

for(const os of ['web','android'] as const){
 test(`F5-N3 (${os}) 返工 on a real delivery card opens the sheet; 档位, 模型 and 会话 menus open; 新会话 is sent`,async()=>{
  const {f,view,card}=await deliveredRoom();try{
   const ui=mountCard(os,view,card);
   assert.ok(ui.button('开终验')&&ui.button('返工'),'the card offers 开终验 and 返工');
   ui.press(ui.button('返工'));
   assert.ok(ui.find(n=>n.type==='NativeModal'&&n.props.title==='返工'),'the rework sheet is the host sheet, which carries its own menu host');
   for(const id of ['round-choice-tier','round-choice-model','round-choice-session']){
    ui.press(ui.host(id));
    const menu=ui.host('popover');assert.ok(menu,id+' opens a menu');
    ui.press(ui.find(n=>n.type==='Pressable'&&n.props.accessibilityLabel==='关闭菜单'));
    assert.equal(ui.host('popover'),undefined,id+' menu closes');
   }
   ui.press(ui.host('round-choice-session'));
   const fresh=ui.mr.nodes(ui.host('popover')).find(n=>n.type==='Pressable'&&n.props.testID==='menu-new');
   ui.press(fresh);
   assert.equal(ui.host('round-choice-session')&&ui.mr.text(ui.host('round-choice-session')),'新会话');
   const reason=ui.find(n=>n.type==='TextInput'&&n.props.placeholder==='一次写清返工理由')!;reason.props.onChangeText('补一行');ui.mr.render();
   await ui.button('派出返工')!.props.onPress();
   const call=ui.calls.at(-1)!;assert.equal(call[0],'delivery-rework');assert.equal(call[1]['new-session'],true);assert.equal(call[1].reason,'补一行');
   assert.ok(ui.button('开终验'),'the card and its other buttons are still there');
  }finally{f.cleanup();}
 });
}

test('F5-N3 a crash inside the rework sheet stays inside the sheet; the card keeps 开终验 and 返工',async()=>{
 const {f,view,card}=await deliveredRoom();try{
  const ui=mountCard('web',view,card,{'client/controller-api.ts':{useControllerActions:()=>({isWritable:()=>true,pending:false,error:null,requests:[],run:async()=>true}),useControllerOptions:()=>{throw Error('boom');}}});
  ui.press(ui.button('返工'));
  assert.match(ui.mr.text(),/这部分没能显示：boom/);
  assert.ok(ui.button('开终验')&&ui.button('返工'),'the rest of the card still works');
 }finally{f.cleanup();}
});

test('F5-N3 a crash in the card body leaves a short note instead of an empty card',async()=>{
 const {f,view,card}=await deliveredRoom();try{
  const ui=mountCard('web',view,card,{'client/check-badge.tsx':{ChecksBadge:()=>{throw Error('bad receipt');}}});
  assert.match(ui.mr.text(),/这张卡片没能显示：bad receipt/);
 }finally{f.cleanup();}
});

test('F5-N3 a select outside any menu host renders and does nothing when pressed, instead of crashing',()=>{
 const mr=miniReact();
 const ui=loadSource('client/ui.tsx',host('web',mr),{'client/provider-png.ts':{PROVIDER_PNG:{}}});
 mr.render({type:ui.PaletteProvider,props:{theme,narrow:false,children:{type:ui.Select,props:{label:'档位',value:'照做',items:[{id:'a',label:'照做',onPress(){}}],testID:'sel'}}}});
 const box=mr.nodes().find(n=>n.type==='Pressable'&&n.props?.testID==='sel')!;assert.ok(box);box.props.onPress();mr.render();
 assert.equal(mr.nodes().find(n=>n.props?.testID==='popover'),undefined);
});
