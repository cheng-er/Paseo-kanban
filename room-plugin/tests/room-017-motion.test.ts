import test from 'node:test';
import assert from 'node:assert/strict';
import {miniReact,loadSource} from './helpers/mini-react.ts';

class Value{value:number;constructor(n:number){this.value=n;}setValue(n:number){this.value=n;}stopAnimation(){}interpolate(config:any){return {value:this.value,...config};}}
const immediate=(_value:any,_options:any)=>({start:(callback?:any)=>callback?.({finished:true}),stop(){}});

test('0.17 system reduce-motion preference is read, subscribed and removes translation on web',async()=>{
 const mr=miniReact();let changed:(v:boolean)=>void=()=>{},removed=false,value:boolean|undefined;
 const mod=loadSource('client/motion.ts',{react:mr.react,'react-native':{Platform:{OS:'web'},Easing:{cubic:'cubic',out:(v:any)=>v},AccessibilityInfo:{isReduceMotionEnabled:async()=>false,addEventListener:(name:string,fn:any)=>{assert.equal(name,'reduceMotionChanged');changed=fn;return {remove:()=>{removed=true;}};}}}});
 const root={type:()=>{value=mod.useReducedMotion();return null;},props:{}};mr.render(root);assert.equal(value,true);await Promise.resolve();mr.render();assert.equal(value,false);changed(true);mr.render();assert.equal(value,true);
 assert.equal(mod.motionSpec(true).duration,150);assert.equal(mod.motionSpec(true).translate,false);assert.equal(mod.motionSpec(false).useNativeDriver,false);assert.equal(mod.motionSpec(false,true).duration,220);assert.equal(removed,false);
 mr.render(null);assert.equal(removed,true);
 const rejected=miniReact();let fallback:boolean|undefined;
 const failed=loadSource('client/motion.ts',{react:rejected.react,'react-native':{Platform:{OS:'web'},Easing:{cubic:'cubic',out:(v:any)=>v},AccessibilityInfo:{isReduceMotionEnabled:()=>Promise.reject(Error('unavailable')),addEventListener:()=>({remove(){}})}}});
 rejected.render({type:()=>{fallback=failed.useReducedMotion();return null;},props:{}});await Promise.resolve();await Promise.resolve();rejected.render();assert.equal(fallback,false,'preference read failure uses normal motion');rejected.render(null);
});
test('0.17 Android back queues during a transition and deep linking animates only its last push',()=>{
 const mr=miniReact(),listeners:(()=>boolean)[]=[],animations:any[]=[];let depth=2,setDepth:(v:any)=>void=()=>{};
 const ui={usePalette:()=>({t:{bg:'bg'}}),useEscape(){}};
 const mod=loadSource('client/layer-stack.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Platform:{OS:'android'},BackHandler:{addEventListener:(_name:string,fn:any)=>{listeners.push(fn);return {remove(){}};}},View:'View',Animated:{Value,View:'AnimatedView',timing:(_v:any,options:any)=>({start:(done:any)=>animations.push({options,done}),stop(){}})}}},{'client/ui.tsx':ui,'client/motion.ts':{useReducedMotion:()=>false,motionSpec:(_r:boolean,b:boolean)=>({duration:b?220:240}),ND:true,OUT:'out'}});
 const root={type:()=>{const state=mr.react.useState(2);depth=state[0];setDepth=state[1];return {type:mod.LayerStack,props:{depth,onBack:()=>setDepth((n:number)=>Math.max(0,n-1)),layers:[0,1,2].map(i=>({type:'Text',props:{children:'layer '+i}}))}};},props:{}};
 mr.render(root);assert.equal(animations.length,1);assert.equal(animations[0].options.toValue,1);assert.equal(mr.nodes().find(n=>n.props.testID==='task-layer-stack')!.props.pointerEvents,'none');
 listeners.at(-1)!();listeners.at(-1)!();assert.equal(depth,2);animations.shift().done({finished:true});mr.render();assert.equal(depth,1);assert.equal(animations.length,1);animations.shift().done({finished:true});mr.render();assert.equal(depth,0);animations.shift().done({finished:true});mr.render();assert.equal(mr.nodes().find(n=>n.props.testID==='task-layer-stack')!.props.pointerEvents,'auto');
});
test('0.17 save buttons lock width, show busy and done, and keep failures visible',async()=>{
 const mr=miniReact();let finish:(ok:boolean)=>void=()=>{},ok=true;
 const ui:any={Button:'Button',Sheet:'Sheet',usePalette:()=>({small:{},t:{danger:'red'}})};
 const mod=loadSource('client/motion-ui.tsx',{react:mr.react,'react/jsx-runtime':mr.jsxRuntime,'react-native':{Text:'Text',View:'View',Animated:{Value,View:'AnimatedView',timing:immediate}}},{'client/ui.tsx':ui,'client/motion.ts':{useReducedMotion:()=>true,ND:false,OUT:'out'}});
 const root={type:mod.ActionButton,props:{label:'保存',onPress:()=>new Promise<boolean>(resolve=>{finish=resolve;})}};const render=()=>mr.render(root),button=()=>mr.nodes().find(n=>n.type==='Button')!;
 render();mr.nodes().find(n=>n.type==='View'&&n.props.onLayout)!.props.onLayout({nativeEvent:{layout:{width:96}}});render();button().props.onPress();render();assert.equal(button().props.busy,true);assert.equal(button().props.disabled,true);assert.equal(button().props.style.at(-1).minWidth,96);finish(false);await Promise.resolve();render();assert.equal(button().props.busy,false);assert.match(mr.text(),/操作未完成/);assert.equal(button().props.style.at(-1).minWidth,undefined);
 button().props.onPress();finish(ok);await Promise.resolve();render();assert.equal(button().props.done,true);
});
