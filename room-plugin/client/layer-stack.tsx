import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Animated,View} from 'react-native';
import {useBackClose} from './back.ts';
import {useEscape,usePalette} from './ui.tsx';
import {motionSpec,ND,OUT,useReducedMotion} from './motion.ts';

// 0.17.0: ordinary Views preserve plugin contexts and each parent's scroll position.
export function LayerStack({depth,onBack,layers}:{depth:number;onBack:()=>void;layers:ReactNode[]}){
 const reduce=useReducedMotion(),p=usePalette(),[width,setWidth]=useState(320),[pair,setPair]=useState<{low:number;high:number}|null>(null),value=useRef(new Animated.Value(1)).current,last=useRef(0),busy=useRef(false),queued=useRef(0),latest=useRef(onBack),retained=useRef<ReactNode[]>([]);latest.current=onBack;
 layers.forEach((layer,i)=>{if(layer)retained.current[i]=layer;});
 const back=()=>{if(busy.current)queued.current++;else latest.current();};
 useBackClose(depth>0,back);useEscape(depth>0,back);
 useEffect(()=>{
  if(last.current===depth)return;
  const returning=depth<last.current,low=returning?depth:depth-1,high=returning?last.current:depth;
  last.current=depth;busy.current=true;setPair({low,high});value.setValue(returning?1:0);
  const spec=motionSpec(reduce,returning),animation=Animated.timing(value,{toValue:returning?0:1,duration:spec.duration,easing:OUT,useNativeDriver:ND});
  animation.start(({finished})=>{if(!finished)return;busy.current=false;setPair(null);if(queued.current){queued.current--;latest.current();}});
  return()=>{animation.stop();busy.current=false;};
 },[depth]);
 return <View testID="task-layer-stack" onLayout={e=>setWidth(e.nativeEvent.layout.width)} pointerEvents={pair?'none':'auto'} style={{flex:1,minHeight:0,overflow:'hidden'}}>{layers.map((layer,i)=>{
  const low=pair?.low===i,high=pair?.high===i,visible=pair?low||high:i===depth;
  return <Animated.View key={i} testID={`task-layer-${i}`} pointerEvents={visible&&i===depth?'auto':'none'} accessibilityElementsHidden={i!==depth} importantForAccessibility={i===depth?'auto':'no-hide-descendants'} style={{position:'absolute',inset:0,display:visible?'flex':'none',backgroundColor:p.t.bg,opacity:pair?value.interpolate({inputRange:[0,1],outputRange:high?[0,1]:[1,0]}):1,transform:pair&&!reduce?[{translateX:value.interpolate({inputRange:[0,1],outputRange:high?[width,0]:[0,-0.25*width]})}]:[]}}>{layer??(pair||i<2?retained.current[i]:null)}</Animated.View>;
 })}</View>;
}
