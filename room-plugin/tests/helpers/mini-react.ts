import fs from 'node:fs';import vm from 'node:vm';import path from 'node:path';import {createRequire} from 'node:module';import {URL} from 'node:url';

// F5-N3: a small renderer that really runs function and class components, contexts, refs and effects,
// so a surface can be rendered end to end with the plugin's real ui.tsx. Only host APIs are faked.
// `Portal` drops every context, like Paseo's native sheet that renders outside the plugin tree.
export const PORTAL=Symbol('portal');
const FRAGMENT=Symbol.for('mini.fragment');

export interface Node{type:any;props:any;key?:any;out?:any;name?:string}

export function miniReact(measure:(cb:(...a:number[])=>void)=>void=cb=>cb(0,0,400,600)){
 const slots=new Map<string,any[]>(),instances=new Map<string,any>();let effects:(()=>void)[]=[];
 let current:{path:string;i:number}|null=null,ctxValues=new Map<any,any>(),dirty=false,root:any=null,tree:any=null,visited=new Set<string>();
 const same=(a:any[]|undefined,b:any[]|undefined)=>!!a&&!!b&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
 const hook=()=>{if(!current)throw Error('hook outside a component');let s=slots.get(current.path);if(!s)slots.set(current.path,s=[]);return {s,i:current.i++};};
 // Like React's, a plain function (callable with .call), not a class.
 function Component(this:any,props:any){this.props=props;}
 Component.prototype.isReactComponent={};
 Component.prototype.setState=function(this:any,u:any){this.state={...this.state,...(typeof u==='function'?u(this.state,this.props):u)};dirty=true;};
 const react:any={
  Component,Fragment:FRAGMENT,
  useState(init:any){const {s,i}=hook();if(!(i in s))s[i]=typeof init==='function'?init():init;const k=i;return [s[k],(n:any)=>{const next=typeof n==='function'?n(s[k]):n;if(!Object.is(next,s[k])){s[k]=next;dirty=true;}}];},
  useRef(init:any){const {s,i}=hook();if(!(i in s))s[i]={current:init};return s[i];},
  useMemo(fn:()=>any,deps?:any[]){const {s,i}=hook(),prev=s[i];if(prev&&same(prev.deps,deps))return prev.value;const value=fn();s[i]={deps,value};return value;},
  useCallback(fn:any,deps?:any[]){return react.useMemo(()=>fn,deps);},
  useEffect(fn:()=>any,deps?:any[]){const {s,i}=hook(),prev=s[i];if(!prev||!same(prev.deps,deps)){s[i]={deps,cleanup:prev?.cleanup};effects.push(()=>{s[i].cleanup?.();s[i].cleanup=fn();});}},
  useContext(ctx:any){return ctxValues.has(ctx)?ctxValues.get(ctx):ctx.defaultValue;},
  createContext(defaultValue:any){const ctx:any={defaultValue};ctx.Provider={$$provider:ctx};return ctx;},
  createElement(type:any,props:any,...children:any[]){return {type,props:{...props,...(children.length?{children:children.length===1?children[0]:children}:{})},key:props?.key};},
 };
 react.useLayoutEffect=react.useEffect;
 const jsx=(type:any,props:any,key?:any)=>({type,props,key});
 const jsxRuntime={jsx,jsxs:jsx,Fragment:FRAGMENT};
 function expand(node:any,at:string):any{
  if(node===null||node===undefined||typeof node==='boolean')return null;
  if(typeof node!=='object')return node;
  if(Array.isArray(node))return node.map((c,i)=>expand(c,at+'/'+(c&&typeof c==='object'&&c.key!=null?'k'+c.key:i)));
  const {type,props={}}=node;
  if(type===FRAGMENT)return expand(props.children,at+'/F');
  if(type===PORTAL){const saved=ctxValues;ctxValues=new Map();try{return {type:'Portal',props:{children:expand(props.children,at+'/portal')}};}finally{ctxValues=saved;}}
  if(type&&typeof type==='object'&&type.$$provider){const ctx=type.$$provider,had=ctxValues.has(ctx),old=ctxValues.get(ctx);ctxValues.set(ctx,props.value);try{return expand(props.children,at+'/P');}finally{if(had)ctxValues.set(ctx,old);else ctxValues.delete(ctx);}}
  if(typeof type==='function'){
   const name=type.displayName||type.name||'anon',me=at+'/'+name+(node.key==null?'':':'+node.key);visited.add(me);
   if(type.prototype instanceof (Component as any)){
    let inst=instances.get(me);if(!inst){inst=new (type as any)(props);inst.state=inst.state??{};instances.set(me,inst);}
    const prevProps=inst.props;inst.props=props;
    if(inst.componentDidUpdate&&prevProps!==props)effects.push(()=>inst.componentDidUpdate(prevProps));
    let out;try{out=expand(inst.render(),me);}catch(error){if(!type.getDerivedStateFromError)throw error;inst.state={...inst.state,...type.getDerivedStateFromError(error)};inst.componentDidCatch?.(error,{});out=expand(inst.render(),me);}
    return {type,name,props,out};
   }
   const saved=current;current={path:me,i:0};let rendered;try{rendered=type(props);}finally{current=saved;}
   return {type,name,props,out:expand(rendered,me)};
  }
  if(props.ref&&typeof props.ref==='object'&&props.ref.current==null)props.ref.current={measureInWindow:measure,measure:(cb:any)=>measure((x,y,w,h)=>cb(0,0,w,h,x,y))};
  return {type,props:{...props,children:'children' in props&&typeof props.children!=='function'?expand(props.children,at+'/'+String(type)):props.children},key:node.key};
 }
 function render(element?:any){if(element!==undefined)root=element;let n=0;do{dirty=false;visited=new Set();tree=expand(root,'');for(const [at,values]of slots)if(!visited.has(at)){values.forEach(v=>v?.cleanup?.());slots.delete(at);instances.delete(at);}const run=effects;effects=[];run.forEach(f=>f());if(++n>25)throw Error('render loop');}while(dirty);return tree;}
 function nodes(from:any=tree):Node[]{const all:Node[]=[];const walk=(n:any)=>{if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;all.push(n);if('out' in n)walk(n.out);else walk(n.props?.children);};walk(from);return all;}
 const text=(from?:any)=>nodes(from).filter(n=>n.type==='Text').flatMap(n=>[].concat(n.props.children)).filter(c=>typeof c==='string'||typeof c==='number').join('');
 return {react,jsxRuntime,render,nodes,text,tree:()=>tree};
}

/** Loads a client module and its relative imports from source; bare imports must be listed in `bare`. */
export function loadSource(entry:string,bare:Record<string,unknown>,overrides:Record<string,unknown>={}){
 const ts=createRequire(import.meta.url)('typescript'),base=new URL('../../',import.meta.url),cache=new Map<string,{exports:any}>();
 const context=vm.createContext({console,setTimeout,clearTimeout,setInterval,clearInterval,Date,Error,TypeError,structuredClone,Promise,Symbol,Map,Set,JSON,Math,Number,String,Object,Array,RegExp});
 const resolve=(from:string,id:string)=>path.posix.normalize(path.posix.join(path.posix.dirname(from),id));
 function load(rel:string):any{
  if(rel in overrides)return overrides[rel];
  const hit=cache.get(rel);if(hit)return hit.exports;
  const source=fs.readFileSync(new URL(rel,base),'utf8');
  const code=ts.transpileModule(source,{fileName:rel,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const mod={exports:{}};cache.set(rel,mod);
  vm.runInContext('(function(exports,require,module){'+code+'\n})',context)(mod.exports,(id:string)=>{if(id.startsWith('.'))return load(resolve(rel,id));if(!(id in bare))throw Error('Unprovided boundary '+id+' (from '+rel+')');return bare[id];},mod);
  return mod.exports;
 }
 return load(entry);
}
