import test from 'node:test';
import assert from 'node:assert/strict';
import { miniReact, loadSource } from './helpers/mini-react.ts';

test('0.18 colors: provider marks change only inside the task board scope', () => {
 const mr=miniReact();
 const ui=loadSource('client/ui.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text',Image:'Image',Platform:{OS:'web'}},'@getpaseo/plugin/client/react-native':{}},{'client/back.ts':{useBackClose(){}}});
 const theme={colors:{surface0:'#ffffff',surface1:'#f7f7f7',surface2:'#eeeeee',foreground:'#171717',foregroundMuted:'#666666',border:'#cccccc',accent:'#2470dc',accentForeground:'#ffffff',statusSuccess:'#218249',statusWarning:'#b96b09',statusDanger:'#cd3030'}};
 const tile={type:ui.Tile,props:{provider:'codex'}};
 const render=(scoped:boolean)=>{mr.render({type:ui.PaletteProvider,props:{theme,narrow:false,children:scoped?{type:ui.TaskBoardStyleScope,props:{children:tile}}:tile}});return mr.nodes().find(n=>n.type==='Image')!.props.style.tintColor;};
 const outside=render(false),inside=render(true);
 assert.notEqual(inside,outside,'task board provider must have a colored mark');
 assert.equal(render(false),outside,'legacy colors must remain unchanged');
});

import { boardTokens, boardProviderColors, statusColor, stageColor, lineColor, contrast, stageTrack, blend } from '../client/task-colors.ts';
import type { Tokens } from '../client/ui.tsx';
const themes=[{dark:false,bg:'#ffffff',surface:'#f8f8f8',surface2:'#eeeeee',fg:'#161616',fg2:'#333333',muted:'#707070',faint:'#999999',accent:'#3273dc',ok:'#2a914f',warn:'#e9a017',danger:'#df3939',info:'#336ac8',lav:'#7c5cc4'},
 {dark:true,bg:'#16181c',surface:'#22252a',surface2:'#30343a',fg:'#f3f4f6',fg2:'#dddddd',muted:'#9ca3af',faint:'#777777',accent:'#84acff',ok:'#69d491',warn:'#f5c465',danger:'#ff8e8e',info:'#99bbff',lav:'#b39cf0'}].map(t=>boardTokens(t as Tokens));

test('0.18 colors: every status has a semantic color and unknown status stays neutral',()=>{
 for(const t of themes){
  for(const s of ['running','dispatching','checking','current'])assert.equal(statusColor(t,s),statusColor(t,'active'));
  assert.equal(statusColor(t,'done'),t.ok);
  assert.equal(statusColor(t,'delivered'),t.lav);
  for(const s of ['pending','permission','question','blocked'])assert.equal(statusColor(t,s),t.warn);
  for(const s of ['error','interrupted','aborted'])assert.equal(statusColor(t,s),t.danger);
  for(const s of ['stopped','dropped','unknown'])assert.equal(statusColor(t,s),t.muted);
  assert.notEqual(statusColor(t,'running'),statusColor(t,'done'));
 }
});
test('0.18 colors: provider palette covers known vendors and neutral fallback',()=>{
 for(const t of themes){
  const marks=['claude','codex','devin','deepseek'].map(v=>boardProviderColors(t,v));
  assert.equal(new Set(marks.map(c=>c.fg)).size,4);
  assert.deepEqual(boardProviderColors(t,'future-vendor'),boardProviderColors(t,'unknown'));
  for(const m of marks)assert.ok(contrast(m.fg,m.bg)>=4.5);
 }
});
test('0.18 colors: stage segments reflect completion, active, todo, skipped and blockage',()=>{
 for(const t of themes){
  const stage:any={state:'current',lineIds:[],stuck:false,worker:{kind:'controller'}};
  assert.equal(stageColor(t,stage),statusColor(t,'current'));
  assert.equal(stageColor(t,{...stage,stuck:true}),t.warn);
  for(const state of ['done','todo','skipped'])assert.equal(stageColor(t,{...stage,state}),statusColor(t,state));
  assert.equal(stageColor(t,{...stage,lineIds:['L1']},{lines:[{id:'L1',done:false,phase:'error',current:null} as any]}),t.danger);
  assert.equal(lineColor(t,{done:false,phase:'running'},{phase:'running',quiet:true,aborted:null}),t.warn);
 }
});
test('0.18 colors: theme tokens drive semantic colors and both modes meet contrast',()=>{
 for(const state of ['running','done','delivered','blocked','error','unknown']){
  assert.notEqual(statusColor(themes[0],state),statusColor(themes[1],state));
  for(const t of themes){assert.ok(contrast(statusColor(t,state),t.surface)>=4.5);assert.ok(contrast(statusColor(t,state),t.surface2)>=3);}
 }
 for(const t of themes)for(const bg of [t.bg,t.surface,t.surface2,t.warnSoft])for(const fg of [t.fg,t.fg2,t.muted,t.faint])assert.ok(contrast(fg,bg)>=4.5);
 const custom={...themes[0],info:'#402080'};assert.equal(statusColor(custom,'running'),custom.info);
});

import {readFileSync} from 'node:fs';
test('v8: unfinished tracks are pale, completion is 70 percent success',()=>{
 for(const t of themes){
  const todo={state:'todo',lineIds:[]} as any;
  assert.notEqual(stageTrack(t,todo),t.muted);
  assert.ok(contrast(stageTrack(t,todo),t.bg)<1.6);
  assert.equal(stageTrack(t,{...todo,state:'done'}),blend(t.ok,t.bg,0.7));
 }
});
test('v8: cards have no left stripe and question options wrap without full width',()=>{
 const board=readFileSync('client/task-board.tsx','utf8'),workspace=readFileSync('client/task-workspace.tsx','utf8');
 assert.doesNotMatch(board+workspace,/borderLeftWidth/);
 assert.match(board,/backgroundColor:pressed\?p.t.surface2:p.t.bg/);
 const mr=miniReact();
 const {questionContent}=loadSource('client/question-content.tsx',{'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text'}},{'client/ui.tsx':{Button:'Button'}});
 mr.render(questionContent({id:'Q1',question:'Pick',answer:null,recommend:'A',options:[{key:'A',text:'Alpha'},{key:'B',text:'Beta'}]},{body:{},strong:{}},false,()=>{},'Button',true));
 assert.ok(mr.nodes().some(n=>n.props.style?.flexDirection==='row'&&n.props.style.flexWrap==='wrap'));
 for(const n of mr.nodes().filter(n=>n.type==='Button')){assert.equal(n.props.style.alignSelf,'flex-start');assert.equal(n.props.style.width,undefined);}
});
test('v8: status chip derives its tint and readable dot from the supplied semantic color',()=>{
 const mr=miniReact();
 const ui=loadSource('client/ui.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{View:'View',Text:'Text',Platform:{OS:'web'}},'@getpaseo/plugin/client/react-native':{}},{'client/back.ts':{useBackClose(){}}});
 for(const t of themes){
  mr.render({type:ui.PaletteProvider,props:{theme:{colors:{surface0:t.bg,surface1:t.surface,surface2:t.surface2,foreground:t.fg,foregroundMuted:t.muted,border:'#888888',accent:t.accent,accentForeground:t.bg,statusSuccess:t.ok,statusWarning:t.warn,statusDanger:t.danger}},children:{type:ui.StatusChip,props:{color:t.info,label:'运行中',testID:'badge'}}}});
  const badge=mr.nodes().find(n=>n.type==='View'&&n.props.testID==='badge')!,dot=mr.nodes().find(n=>n.props.style?.width===6)!;
  assert.equal(badge.props.style.backgroundColor,blend(t.info,t.bg,0.12));
  assert.ok(contrast(dot.props.style.backgroundColor,badge.props.style.backgroundColor)>=4.5);
 }
});
