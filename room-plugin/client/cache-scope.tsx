import {createContext,useContext,createElement,Fragment,type ComponentType,type ReactNode} from 'react';
import {cachePartition,type CachePartition,type CacheRoot} from '../shared/core/client-cache.ts';
import {PLUGIN_VERSION} from '../shared/version.ts';
const Scope=createContext<CachePartition|null>(null);
export function partitionFor(hostId:string){
 const global=globalThis as typeof globalThis&{__discussionRoom?:CacheRoot};
 return cachePartition(global.__discussionRoom??={partitions:{}},hostId,PLUGIN_VERSION);
}
export function useCachePartition():CachePartition{const partition=useContext(Scope);if(!partition)throw Error('任务台缓存缺少宿主身份');return partition;}
/** Paseo's native sheet renders in a host portal outside the plugin tree; carry the partition across it. */
export function useOptionalCachePartition(){return useContext(Scope);}
export function CacheScopeProvider({value,children}:{value:CachePartition|null;children:ReactNode}){return value?createElement(Scope.Provider,{value},children):createElement(Fragment,null,children);}
export function withCacheScope<P extends {host:{id:string}}>(Component:ComponentType<P>):ComponentType<P>{
 return function Scoped(props:P){const partition=partitionFor(props.host.id);return createElement(Scope.Provider,{value:partition},createElement(Component,{...props,key:JSON.stringify([partition.hostId,partition.version])}));};
}
export function resourceKey(partition:CachePartition,resource:string){return ['discussion-room',partition.hostId,partition.version,resource];}
