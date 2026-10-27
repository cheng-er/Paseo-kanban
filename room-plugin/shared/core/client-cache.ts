export interface CachedResource<T=unknown>{data:T;updatedAt:number;worker:string|null;revision:string|null}
export interface ScrollAnchor{itemId:string|null;offset:number;pinned:boolean}
export interface RetainedRequest{id:string;roomId:string;action:string;payload:Record<string,unknown>;fingerprint:string;baseSeq:number;input?:Record<string,unknown>;phase:'sending'|'unconfirmed';status?:'missing'|'partial'|'in-progress';error?:string}
export interface CachePartition{hostId:string;version:string;screen:Record<string,any>;newRoom:Record<string,any>;drafts:Record<string,any>;controllerUi:Record<string,any>;panelUi:Record<string,any>;resources:Record<string,CachedResource>;roomLru:string[];anchors:Record<string,ScrollAnchor>;requests:Record<string,RetainedRequest>;readSeq:Record<string,number>;connectionSeen:Record<string,boolean>}
export interface CacheRoot{partitions:Record<string,CachePartition>}
export function copyJson<T>(value:T):T{return JSON.parse(JSON.stringify(value,(_key,v)=>{if(['function','symbol','bigint'].includes(typeof v))throw Error('缓存只允许JSON数据');return v;}));}
export function canonicalJson(value:unknown):string{const normalize=(v:any):any=>Array.isArray(v)?v.map(normalize):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,normalize(v[k])])):v;return JSON.stringify(normalize(value));}
export function cachePartition(root:CacheRoot,hostId:string,version:string):CachePartition{
 if(!hostId||!version)throw Error('任务台缓存缺少宿主或插件版本');
 for(const key of Object.keys(root.partitions))if(root.partitions[key].version!==version)delete root.partitions[key];
 const key=JSON.stringify([hostId,version]);
 return root.partitions[key]??=( {hostId,version,screen:{value:{kind:'list'},hasMemory:false,hydrated:false,dirtyBeforeHydrate:false,persisted:'',baseVersion:0,conflict:null,error:null,generation:0},newRoom:{value:{},hydrated:false,dirtyBeforeHydrate:false,persisted:'',baseVersion:0,conflict:null,error:null},drafts:{},controllerUi:{},panelUi:{},resources:{},roomLru:[],anchors:{},requests:{},readSeq:{},connectionSeen:{}} );
}
export function readResource<T>(partition:CachePartition,key:string):CachedResource<T>|null{const value=partition.resources[key];if(key.startsWith('room:')&&value)touchRoom(partition,key.slice(5));return value as CachedResource<T>??null;}
function touchRoom(partition:CachePartition,id:string){partition.roomLru=[id,...partition.roomLru.filter(r=>r!==id)];}
export function putResource<T>(partition:CachePartition,key:string,value:CachedResource<T>):string[]{
 if(!Number.isFinite(value.updatedAt)||value.updatedAt<0)throw Error('缓存时间无效');
 partition.resources[key]=copyJson(value);if(!key.startsWith('room:'))return [];
 touchRoom(partition,key.slice(5));const evicted=partition.roomLru.splice(3);for(const id of evicted)delete partition.resources['room:'+id];return evicted;
}
export function setAnchor(partition:CachePartition,key:string,anchor:ScrollAnchor){if(!Number.isFinite(anchor.offset))throw Error('滚动偏移无效');partition.anchors[key]=copyJson(anchor);}
export function requestFingerprint(action:string,payload:Record<string,unknown>,baseSeq:number|null,extra?:Record<string,unknown>):string{return canonicalJson({action,payload,baseSeq,...(extra&&Object.values(extra).some(v=>v!==undefined)?{extra}: {})});}
