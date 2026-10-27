import type {ControllerAdapter} from './adapter/paseo.ts';
import type {Room} from './store.ts';
import type {ControllerLine,ControllerRound} from '../shared/core/controller.ts';
import {realpathOrVanished} from './realpath.ts';

// 0.14.3 (R02): only a vanished directory (ENOENT/ENOTDIR) compares by its resolved path; any other
// realpath failure propagates — an unverifiable root must not be silently treated as unclaimed.
const canonical=(dir:string)=>realpathOrVanished(dir).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const inside=(parent:string,child:string)=>{const p=canonical(parent),c=canonical(child);return c===p||c.startsWith(p+'/');};

/**
 * 0.13.1: Paseo registers a sidebar project for every directory a workspace is created in.
 * The room removes only projects its own round workspace brought into existence, and only once
 * no active workspace is left anywhere under that root. Removing a project never deletes files.
 *
 * 0.13.2 (C05/C06): a claim names the project id as well as its root, so a project re-created
 * later at the same path is never mistaken for the room's. The host offers no atomic
 * "remove if empty": between the last "no active workspace" listing and the remove call there is
 * a short window in which another client's brand-new workspace under the same root would be
 * archived along with the project. Single-user odds are low and the caller accepted this residual
 * risk on 2026-10-13 (C05); the "no other await" arrangement narrows the window but cannot close
 * it. A candidate that is still
 * occupied or whose remove failed is retried in the background with exponential backoff
 * (5 minutes, doubling, at most 1 hour), independent of any further archive. Candidates come
 * from the ledger, so a restart recovers them; only the backoff timing is in memory.
 */
export class ProjectCleanup {
 static readonly RETRY_BASE_MS=5*60_000;
 static readonly RETRY_MAX_MS=60*60_000;
 private adapter:ControllerAdapter;private clock:()=>number;private onError:((reason:string,roomId:string)=>void)|null;
 private retries=new Map<string,{attempt:number;next:number;reason:string}>();
 constructor(adapter:ControllerAdapter,clock:()=>number=Date.now,onError:((reason:string,roomId:string)=>void)|null=null){this.adapter=adapter;this.clock=clock;this.onError=onError;}
 /** Project roots before a workspace is created; null means unknown, and nothing will be claimed. */
 async snapshot():Promise<Set<string>|null>{try{return new Set((await this.adapter.listProjects()).map(p=>canonical(p.root)));}catch{return null;}}
 async recordCreated(room:Room,line:ControllerLine,round:ControllerRound,workspaceId:string,before:Set<string>|null){
  if(!before||round.createdProjectRoot)return;
  try{
   const workspace=(await this.adapter.listWorkspaces()).find(w=>w.id===workspaceId);
   if(!workspace?.projectRoot||before.has(canonical(workspace.projectRoot)))return;
   const project=(await this.adapter.listProjects()).find(p=>canonical(p.root)===canonical(workspace.projectRoot));
   if(!project)return;
   room.append({event:'round_project_created',line_id:line.id,round:round.n,project_root:workspace.projectRoot,project_id:project.id});
  }catch{/* unknown origin: keep the project */}
 }
 /** Projects the room created and has not removed yet, excluding the room's own project directory. id is null on 0.13.1 records. */
 claims(room:Room,keep?:string|null):{root:string;id:string|null}[]{
  const c=room.state.controller;if(!c)return [];
  // 0.14.3 r1 (RV05): an unverifiable root must not abort enumeration — a claim whose canonical
  // path cannot be computed is still emitted, keyed by its raw root, so sweep can back it off
  // instead of the whole scan dying. r3 (R2-03): sweep passes the keep it already verified so
  // the room's project dir is canonicalized exactly once; callers that don't remove
  // (due/candidates) compute it here and fall back to raw claims on failure.
  let keepBroken=false;
  if(keep===undefined){keep=null;if(room.state.projectDir){try{keep=canonical(room.state.projectDir);}catch{keepBroken=true;}}}
  const claims=new Map<string,{root:string;id:string|null}>();
  for(const l of c.lines)for(const r of l.rounds){
   if(!r.createdProjectRoot||r.projectRemoved)continue;
   let canon:string|null=null;if(!keepBroken){try{canon=canonical(r.createdProjectRoot);}catch{/* unverifiable root: still a claim */}}
   if(canon!==null&&canon===keep)continue;
   claims.set((canon??r.createdProjectRoot)+'|'+(r.createdProjectId??''),{root:r.createdProjectRoot,id:r.createdProjectId??null});
  }
  return [...claims.values()];
 }
 candidates(room:Room){return [...new Set(this.claims(room).map(c=>c.root))];}
 // 0.14.3 r1 (RV05): the backoff key uses the raw claim root — canonicalizing could throw again on
 // the very path that just failed, which would leave the failure outside the retry map.
 private key(room:Room,claim:{root:string;id:string|null}){return room.id+'|'+claim.root+'|'+(claim.id??'');}
 /** True when some claim of this room has never been tried in this process or its backoff has expired. */
 due(room:Room):boolean{const now=this.clock();return this.claims(room).some(c=>{const r=this.retries.get(this.key(room,c));return !r||r.next<=now;});}
 /** Backoff state for tests and diagnostics. */
 retryState(room:Room,root:string,id:string|null=null){return this.retries.get(this.key(room,{root,id}))??null;}
 private settled(room:Room,claim:{root:string;id:string|null}){this.retries.delete(this.key(room,claim));}
 private deferred(room:Room,claim:{root:string;id:string|null},fresh:boolean,reason:string,report=false){
  const key=this.key(room,claim),previous=fresh?0:this.retries.get(key)?.attempt??0,attempt=previous+1;
  // r2 (R1-03): the reason is queryable via retryState; exceptional ones are reported once per
  // key and again only when the reason changes — not on every scan.
  if(report&&this.retries.get(key)?.reason!==reason)this.onError?.(reason,room.id);
  this.retries.set(key,{attempt,next:this.clock()+Math.min(ProjectCleanup.RETRY_BASE_MS*2**(attempt-1),ProjectCleanup.RETRY_MAX_MS),reason});
 }
 /**
  * Removes every claim whose root has no active workspace left. `fresh` (a workspace was just
  * archived) restarts the backoff of anything still left over; the background retry keeps doubling it.
  */
 async sweep(room:Room,options:{fresh?:boolean}={}){
  const fresh=options.fresh??true;
  // r2 (R1-02): when the room's own project dir cannot be verified, the keep-check cannot run —
  // defer every claim of this room with the reason rather than risk removing what it must keep.
  // r3 (R2-03): it is canonicalized exactly once here and handed to claims().
  let keep:string|null=null;
  if(room.state.projectDir){try{keep=canonical(room.state.projectDir);}catch(error){for(const c of this.claims(room))this.deferred(room,c,fresh,'房间项目目录核对失败：'+String(error),true);return;}}
  for(const claim of this.claims(room,keep)){
   // 0.14.3 r1 (RV05): a realpath failure inside a candidate's checks defers that candidate into
   // the existing backoff — nothing is removed while its root cannot be verified, and one broken
   // candidate cannot starve the rest.
   try{
   const root=claim.root;
   // r3 designer fix: a claim emitted raw (its root failed canonical inside claims()) skipped the
   // keep-check there; re-run it here so a now-verifiable root equal to the room's own project dir
   // is still excluded. A second failure throws into the catch below and defers.
   if(keep!==null&&canonical(root)===keep)continue;
   let projects:{id:string;root:string}[],workspaces:{cwd:string;projectRoot:string}[];
   try{projects=await this.adapter.listProjects();workspaces=await this.adapter.listWorkspaces();}catch(error){for(const c of this.claims(room))this.deferred(room,c,fresh,'宿主列表失败：'+String(error),true);return;}
   // C05: no other await sits between the last query above and the remove below — this narrows but
   // does not close the window in which another client's new workspace would be archived too.
   const atRoot=projects.filter(p=>canonical(p.root)===canonical(root));
   const project=claim.id?atRoot.find(p=>p.id===claim.id):atRoot[0];
   if(!project){
    // Gone already, or the root now belongs to a project re-created after the claim: never touch that one.
    room.append({event:'project_removed',project_root:root,project_id:claim.id,absent:true});this.settled(room,claim);continue;
   }
   if(workspaces.some(w=>w.projectRoot&&canonical(w.projectRoot)===canonical(root)||w.cwd&&inside(root,w.cwd))){this.deferred(room,claim,fresh,'占用中');continue;}
   // r3 (R2-05): the room may have turned read-only since this sweep started — never run a host
   // change the ledger can no longer record. Deferred without reporting; the read-only reason is
   // already surfaced on the room itself.
   if(room.readOnlyReason){this.deferred(room,claim,fresh,'房间只读：'+room.readOnlyReason);continue;}
   // r3 (R2-04): removeProject is a host call — its failure is reported like the other
   // exceptional reasons (first time and on reason change).
   try{await this.adapter.removeProject(project.id);}catch(error){this.deferred(room,claim,fresh,'移除失败：'+String(error),true);continue;}
   room.append({event:'project_removed',project_root:root,project_id:project.id});this.settled(room,claim);
   }catch(error){this.deferred(room,claim,fresh,'目录核对失败：'+String(error),true);}
  }
 }
}
