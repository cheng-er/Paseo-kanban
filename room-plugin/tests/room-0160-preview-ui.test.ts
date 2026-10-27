import test from 'node:test';
import assert from 'node:assert/strict';
import {miniReact,loadSource} from './helpers/mini-react.ts';
import {flushHooks} from './helpers/hook-runtime.ts';
import {panelHarness} from './helpers/panel-harness.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';

function harness(){
 const mr=miniReact(),calls:any[]=[],state:any={reply:{ok:true,file:{path:'DELIVERY.md',name:'DELIVERY.md',size:300000,kind:'text',text:'原文内容',truncated:true,references:['images/shot.png','logs/test.txt']}},gate:null};
 const ui:any={usePalette:()=>({t:{},small:{},faint:{},strong:{},mono:{fontFamily:'monospace'}}),Button:'Button',Sheet:(props:any)=>props.open?{type:'Sheet',props}:null};
 const mod=loadSource('client/result-preview.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Image:'Image',Text:'Text',View:'View'},'@getpaseo/plugin/client/react-native':{ScrollView:'ScrollView'}},{'shared/contracts.ts':{controllerArtifactRpc:{}},'client/ui.tsx':ui,'client/rpc.ts':{useRpc:()=>async(input:any)=>{calls.push(input);if(state.gate)await state.gate;return state.reply;}}});
 const props={roomId:'r',lineId:'L1',round:2,workdir:'D:\\copy',resultPath:'D:\\copy\\DELIVERY.md'};
 const render=()=>mr.render({type:mod.ResultPreview,props});render();
 const button=(label:string)=>mr.nodes().find(n=>n.type==='Button'&&n.props.label===label);
 const press=async(label:string)=>{assert.ok(button(label),label);button(label)!.props.onPress();await flushHooks();render();};
 return {mr,state,props,calls,render,button,press};
}
test('WP8 preview sheet shows scrollable mono text, truncation, images and result references',async()=>{
 const h=harness();await h.press('看结果文件');assert.equal(h.mr.nodes().find(n=>n.type==='Sheet')!.props.nativeModal,true,'preview escapes a short panel row through the host modal');assert.equal(h.calls[0].path,'DELIVERY.md');assert.equal(h.calls[0].round,2);assert.match(h.mr.text(),/原文内容/);assert.match(h.mr.text(),/已截断/);assert.equal(h.mr.nodes().some(n=>n.type==='ScrollView'),false);assert.equal(h.mr.nodes().find(n=>n.type==='Text'&&n.props.selectable&&n.props.children==='原文内容')!.props.style.fontFamily,'monospace');
 h.state.reply={ok:true,file:{path:'images/shot.png',name:'shot.png',kind:'image',size:10,dataUri:'data:image/png;base64,AA==',truncated:false,references:[]}};await h.press('images/shot.png');assert.equal(h.calls[1].path,'images/shot.png');assert.equal(h.mr.nodes().find(n=>n.type==='Image')!.props.style.width,'100%');assert.ok(h.button('返回结果文件'));
});
test('WP8 preview reports read errors and closing ignores late replies; changing rounds resets the sheet',async()=>{
 const h=harness();h.state.reply={ok:false,error:'文件不存在：DELIVERY.md'};await h.press('看结果文件');assert.match(h.mr.text(),/文件不存在/);assert.ok(h.button('重试结果文件'));
 let resolve!:()=>void;h.state.gate=new Promise<void>(r=>resolve=r);h.button('重试结果文件')!.props.onPress();h.render();h.mr.nodes().find(n=>n.type==='Sheet')!.props.onClose();h.render();resolve();await flushHooks();h.render();assert.equal(h.mr.nodes().some(n=>n.type==='Sheet'),false);
 h.state.gate=null;await h.press('看结果文件');h.props.round=3;h.render();assert.equal(h.mr.nodes().some(n=>n.type==='Sheet'),false);
});
test('WP8 panel and narrow line details mount the same result preview with the recorded round and copy',async()=>{
 const panel=panelHarness();try{
  const line=panel.view.lines[0];line.workdir='D:/copy';line.current.resultPath='D:/copy/DELIVERY.md';line.current.checks=[];line.rounds=[line.current];panel.render();panel.find('Pressable',p=>p.accessibilityLabel?.includes('L1'))!.props.onPress();panel.render();
  assert.equal(panel.find('ResultPreview')!.props.round,1);assert.equal(panel.find('ResultPreview')!.props.workdir,'D:/copy');
  const page=controllerRoomHarness(panel.view);page.render(false);await page.find('Pressable',p=>p.accessibilityLabel==='L1 task \u8be6\u60c5')!.props.onPress();await flushHooks();page.render();assert.equal(page.find('ResultPreview')!.props.resultPath,'D:/copy/DELIVERY.md');
 }finally{panel.dispose();}
});



test('0.16.0 fix Android preview splits paragraphs and long lines with one Sheet scroll owner',async()=>{
 const h=harness(),text='段落\n\n'+'文'.repeat(180000);h.state.reply.file.text=text;await h.press('看结果文件');
 const chunks=h.mr.nodes().filter(n=>n.type==='Text'&&n.props.style?.fontFamily==='monospace');
 assert.ok(chunks.length>2);assert.ok(chunks.every(n=>n.props.children.length<=8192));assert.equal(chunks.map(n=>n.props.children).join(''),text);
 assert.equal(h.mr.nodes().filter(n=>n.type==='ScrollView').length,0,'Sheet owns the scroll');
});

test('0.16.0 A04 short log lines share bounded Text blocks without splitting surrogate pairs',async()=>{
 const h=harness(),text=('short log line with detail\n'.repeat(10000)).slice(0,256*1024)+'x'.repeat(8191)+'😀尾行';
 h.state.reply.file.text=text;await h.press('看结果文件');
 const chunks=h.mr.nodes().filter(n=>n.type==='Text'&&n.props.style?.fontFamily==='monospace').map(n=>n.props.children as string);
 assert.ok(chunks.length<=Math.ceil(text.length/4096)+1,`too many Text nodes: ${chunks.length}`);
 assert.ok(chunks.every(text=>text.length<=8192&&!/[\uD800-\uDBFF]$/.test(text)&&! /^[\uDC00-\uDFFF]/.test(text)));
 assert.equal(chunks.join(''),text);assert.equal(h.mr.nodes().filter(n=>n.type==='ScrollView').length,0);
});
