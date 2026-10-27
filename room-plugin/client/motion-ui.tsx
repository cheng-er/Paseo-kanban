import {useEffect,useRef,useState,type ComponentProps,type ReactNode} from 'react';
import {Animated,Text,View} from 'react-native';
import {Button,MenuButton,MenuList,Sheet,usePalette} from './ui.tsx';
import {ND,OUT,useReducedMotion} from './motion.ts';

export function ActionButton(props:Omit<ComponentProps<typeof Button>,'onPress'> & {onPress:()=>unknown}){
 const reduce=useReducedMotion(),p=usePalette(),press=useRef(new Animated.Value(0)).current,doneAlpha=useRef(new Animated.Value(0)).current;
 const [state,setState]=useState<'idle'|'busy'|'done'>('idle'),[error,setError]=useState(''),[width,setWidth]=useState(0),alive=useRef(true),locked=useRef(false),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;clearTimeout(timer.current);press.stopAnimation();doneAlpha.stopAnimation();};},[]);
 const feedback=(down:boolean)=>Animated.timing(press,{toValue:down?1:0,duration:down?80:140,easing:OUT,useNativeDriver:ND}).start();
 const submit=()=>{
  if(locked.current)return;
  setError('');let result:unknown;
  try{result=props.onPress();}catch(e){setError(e instanceof Error?e.message:String(e));return;}
  if(!result||typeof (result as Promise<unknown>).then!=='function')return;
  locked.current=true;setState('busy');
  void Promise.resolve(result).then(ok=>{
   if(!alive.current)return;
   if(ok===false){locked.current=false;setState('idle');setError('操作未完成，请查看错误提示后重试');return;}
   setState('done');doneAlpha.setValue(0);Animated.timing(doneAlpha,{toValue:1,duration:160,easing:OUT,useNativeDriver:ND}).start();
   timer.current=setTimeout(()=>{if(alive.current){locked.current=false;setState('idle');}},500);
  },e=>{if(alive.current){locked.current=false;setState('idle');setError(e instanceof Error?e.message:String(e));}});
 };
 return <View onLayout={e=>{if(state==='idle')setWidth(e.nativeEvent.layout.width);}} style={props.style}><Animated.View style={{opacity:state==='done'?doneAlpha:press.interpolate({inputRange:[0,1],outputRange:[1,0.9]}),transform:reduce?[]:[{scale:press.interpolate({inputRange:[0,1],outputRange:[1,0.97]})}]}}><Button {...props} style={[props.style,{flex:0,flexBasis:'auto',flexGrow:0,flexShrink:0,minWidth:state==='idle'?undefined:width||undefined}]} disabled={props.disabled||state!=='idle'} busy={state==='busy'} done={state==='done'} onPress={submit} onPressIn={()=>feedback(true)} onPressOut={()=>feedback(false)}/></Animated.View>{error?<Text style={[p.small,{color:p.t.danger}]}>{error}</Text>:null}</View>;
}

export function MotionSheet(props:ComponentProps<typeof Sheet>){
 const reduce=useReducedMotion(),[shown,setShown]=useState(props.open),value=useRef(new Animated.Value(0)).current;
 useEffect(()=>{
  if(props.open)setShown(true);
  const animation=Animated.timing(value,{toValue:props.open?1:0,duration:props.open?160:120,easing:OUT,useNativeDriver:ND});
  animation.start(({finished})=>{if(finished&&!props.open)setShown(false);});return()=>animation.stop();
 },[props.open,reduce]);
 if(!shown&&!props.open)return null;
 return <Animated.View pointerEvents={props.open?'auto':'none'} style={{position:'absolute',inset:0,zIndex:50,opacity:value,transform:reduce?[]:[{translateY:value.interpolate({inputRange:[0,1],outputRange:[4,0]})}]}}><Sheet {...props} open>{props.children}</Sheet></Animated.View>;
}

export function MotionEntrance({children}:{children:ReactNode}){
 const reduce=useReducedMotion(),value=useRef(new Animated.Value(0)).current;
 useEffect(()=>{const a=Animated.timing(value,{toValue:1,duration:160,easing:OUT,useNativeDriver:ND});a.start();return()=>a.stop();},[]);
 return <Animated.View style={{opacity:value,transform:reduce?[]:[{translateY:value.interpolate({inputRange:[0,1],outputRange:[4,0]})}]}}>{children}</Animated.View>;
}

export function MotionMenuButton(props:ComponentProps<typeof MenuButton>){
 return <MenuButton {...props} render={close=><MotionEntrance>{props.render?props.render(close):<MenuList items={props.items??[]} close={close}/>}</MotionEntrance>}/>;
}

export function Collapse({open,children,initial=false,delay=0,exitDelay=0,onHidden}:{open:boolean;children:ReactNode;initial?:boolean;delay?:number;exitDelay?:number;onHidden?:()=>void}){
 const reduce=useReducedMotion(),[visible,setVisible]=useState(open),[height,setHeight]=useState(0),progress=useRef(new Animated.Value(open&&!initial?1:0)).current,mountedOpen=useRef(open),started=useRef(false),cached=useRef(children),latest=useRef(onHidden);
 latest.current=onHidden;if(open)cached.current=children;
 useEffect(()=>{
  if(open)setVisible(true);
  if(!height&&open||!open&&!visible)return;
  const first=!started.current;started.current=true;
  if(first&&mountedOpen.current&&open&&!initial){progress.setValue(1);return;}
  const animation=Animated.sequence([Animated.delay(open?delay:exitDelay),Animated.timing(progress,{toValue:open?1:0,duration:reduce?150:open?220:200,easing:OUT,useNativeDriver:false})]);
  animation.start(({finished})=>{if(finished&&!open){setVisible(false);latest.current?.();}});return()=>animation.stop();
 },[open,height,reduce]);
 if(!visible&&!open)return null;
 return <Animated.View testID="motion-collapse" pointerEvents={open?'auto':'none'} accessibilityElementsHidden={!open} style={{overflow:'hidden',height:!height?0:reduce?undefined:progress.interpolate({inputRange:[0,1],outputRange:[0,height]}),opacity:progress,transform:reduce?[]:[{translateY:progress.interpolate({inputRange:[0,1],outputRange:[-6,0]})}]}}><View onLayout={e=>setHeight(e.nativeEvent.layout.height)} style={{position:!reduce||!height?'absolute':'relative',left:0,right:0,top:0}}>{open?children:cached.current}</View></Animated.View>;
}

export function PresenceList({items,animate=true}:{items:{id:string;node:ReactNode}[];animate?:boolean}){
 const [rows,setRows]=useState(()=>items.map(item=>({...item,open:true,initial:false}))),key=items.map(i=>i.id).join('|'),current=useRef(items),first=useRef(true);current.current=items;
 useEffect(()=>{setRows(old=>{const next=current.current.map(item=>({...item,open:true,initial:!first.current&&animate&&!old.some(o=>o.id===item.id)}));old.forEach((item,i)=>{if(!next.some(n=>n.id===item.id))next.splice(Math.min(i,next.length),0,{...item,open:false});});return next;});first.current=false;},[key]);
 return <>{rows.map((row,i)=><Collapse key={row.id} open={row.open} initial={row.initial} delay={Math.min(i,3)*60} exitDelay={500} onHidden={()=>setRows(old=>old.filter(r=>r.id!==row.id))}><View pointerEvents={row.open?'auto':'none'}>{items.find(i=>i.id===row.id)?.node??row.node}</View></Collapse>)}</>;
}

export function FadeSwap({changeKey,children,animate=true}:{changeKey:string;children:ReactNode;animate?:boolean}){
 const reduce=useReducedMotion(),alpha=useRef(new Animated.Value(1)).current,previous=useRef({key:changeKey,node:children}),[frozen,setFrozen]=useState<{node:ReactNode}|null>(null);
 useEffect(()=>{
  if(previous.current.key===changeKey)return;
  const old=previous.current.node;previous.current={key:changeKey,node:children};
  if(reduce||!animate){alpha.setValue(1);setFrozen(null);return;}
  setFrozen({node:old});const out=Animated.timing(alpha,{toValue:0,duration:80,easing:OUT,useNativeDriver:ND});
  out.start(({finished})=>{if(finished){setFrozen(null);Animated.timing(alpha,{toValue:1,duration:160,easing:OUT,useNativeDriver:ND}).start();}});
  return()=>{out.stop();alpha.stopAnimation();alpha.setValue(1);setFrozen(null);};
 },[changeKey,reduce,animate]);
 if(!frozen&&previous.current.key===changeKey)previous.current.node=children;
 return <Animated.View style={{opacity:alpha}}>{frozen?frozen.node:children}</Animated.View>;
}

export function ProgressSegment({filled,color,background,testID,height=5}:{filled:boolean;color:string;background:string;testID?:string;height?:number}){
 const reduce=useReducedMotion(),value=useRef(new Animated.Value(filled?1:0)).current,[width,setWidth]=useState(0);
 useEffect(()=>{const animation=Animated.timing(value,{toValue:filled?1:0,duration:reduce?0:320,easing:OUT,useNativeDriver:ND});animation.start();return()=>animation.stop();},[filled,reduce]);
 return <View testID={testID} onLayout={e=>setWidth(e.nativeEvent.layout.width)} style={{flex:1,height,borderRadius:2,overflow:'hidden',backgroundColor:background}}>{width>0?<Animated.View style={{height,backgroundColor:color,transform:[{translateX:value.interpolate({inputRange:[0,1],outputRange:[-width,0]})}]}}/>:null}</View>;
}

export function DisclosureArrow({open,children}:{open:boolean;children:ReactNode}){
 const reduce=useReducedMotion(),value=useRef(new Animated.Value(open?1:0)).current;
 useEffect(()=>{const a=Animated.timing(value,{toValue:open?1:0,duration:reduce?0:200,easing:OUT,useNativeDriver:ND});a.start();return()=>a.stop();},[open,reduce]);
 return <Animated.View style={{transform:[{rotate:value.interpolate({inputRange:[0,1],outputRange:['0deg','90deg']})}]}}>{children}</Animated.View>;
}
