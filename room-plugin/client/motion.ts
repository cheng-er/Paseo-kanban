import {useEffect,useState} from 'react';
import {AccessibilityInfo,Easing,Platform} from 'react-native';

export const ND=Platform.OS!=='web';
export const OUT=Easing.out(Easing.cubic);
export const motionSpec=(reduce:boolean,back=false)=>({duration:reduce?150:back?220:240,translate:!reduce,useNativeDriver:ND});
// 0.17.0: start quietly until the OS preference resolves; one subscription serves all controls.
let reduced=true,users=0,subscription:{remove:()=>void}|undefined,generation=0;
const listeners=new Set<(next:boolean)=>void>();
function publish(next:boolean){reduced=next;for(const listener of listeners)listener(next);}
export function useReducedMotion(){
 const [value,setValue]=useState(reduced);
 useEffect(()=>{
  listeners.add(setValue);setValue(reduced);
  if(users++===0){const request=++generation;subscription=AccessibilityInfo.addEventListener('reduceMotionChanged',next=>{generation++;publish(next);});void AccessibilityInfo.isReduceMotionEnabled().then(next=>{if(request===generation)publish(next);}).catch(()=>{if(request===generation)publish(false);});}
  return ()=>{listeners.delete(setValue);if(--users===0){generation++;subscription?.remove();subscription=undefined;}};
 },[]);
 return value;
}
