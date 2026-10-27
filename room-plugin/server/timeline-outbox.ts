import {roomCards,type RoomCard} from '../shared/core/room-cards.ts';
import type {RoomStore} from './store.ts';
/** Rebuilt from JSONL each boot; receipts describe only this in-memory projection. */
export class TimelineOutbox {
 private store:RoomStore;private append:(agentId:string,card:RoomCard)=>Promise<unknown>;private log:(message:string)=>void;
 private targets:()=>Promise<ReadonlySet<string>|null>;private unavailable=new Set<string>();
 private suspended=new Set<string>();private attempts=new Map<string,symbol>();
 private receipts=new Map<string,string>();private failures=new Map<string,string>();private inflight:Promise<void>|null=null;
 pending=0;
 constructor(store:RoomStore,append:(agentId:string,card:RoomCard)=>Promise<unknown>,log:(message:string)=>void,targets:()=>Promise<ReadonlySet<string>|null>){this.store=store;this.append=append;this.log=log;this.targets=targets;}
 // Registry membership does not prove the host has loaded a stored conversation. Only real
 // lifecycle activity releases an Unknown-agent suspension; never wake it just to write cards.
 observeActivity(agentId:string){this.suspended.delete(agentId);this.attempts.delete(agentId);}
 flush(){if(this.inflight)return this.inflight;this.inflight=Promise.resolve().then(async()=>{this.pending=0;
   // A successful, complete registry read is required. Absence suspends delivery, never deletes data
   // or proves an archive action. A later snapshot can restore the target without reading a timeline.
   let targets:ReadonlySet<string>|null=null,loaded=false;
   for(const room of this.store.rooms.values()){
    const c=room.state.controller;if(!c?.agentId||c.archived||room.state.closed)continue;const target=c.agentId;
    const cards=roomCards(room.state,room.events).filter(card=>this.receipts.get(target+'|'+card.id)!==JSON.stringify(card.data));
    this.pending+=cards.length;if(!cards.length)continue;
    // 0.19 perf: an idle outbox needs no host registry; share one lookup across pending rooms.
    if(!loaded){targets=await this.targets();loaded=true;}
    if(!targets||!targets.has(target)){
     if(targets&&!this.unavailable.has(target)){this.log(`card target unavailable room=${room.id} agent=${target}; writes suspended, cards retained`);this.unavailable.add(target);}
     continue;
    }
    this.unavailable.delete(target);
    if(this.suspended.has(target))continue;
    for(const card of cards){
     const key=target+'|'+card.id,data=JSON.stringify(card.data);
     if(room.state.controller?.agentId!==target||room.state.controller.archived||room.state.closed)break;
     const attempt=Symbol();this.attempts.set(target,attempt);
     try{await this.append(target,card);this.receipts.set(key,data);this.failures.delete(key);this.pending--;}
     catch(e){
      const error=e instanceof Error?e.message:String(e),unknown=/^(?:Request failed: )?Unknown agent(?: ['"]([^'"]+)['"])?(?:\.| requestType=agent\.timeline\.append\.request(?: code=[\w-]+)?)?$/i.exec(error);
      const suspend=!!unknown&&(!unknown[1]||unknown[1]===target)&&this.attempts.get(target)===attempt;
      if(suspend)this.suspended.add(target);
      if(this.failures.get(key)!==error){this.log(suspend?`card target unloaded room=${room.id} agent=${target}; writes suspended until activity, cards retained: ${error}`:`card pending room=${room.id} card=${card.id}: ${error}`);this.failures.set(key,error);}
      break;
     }finally{if(this.attempts.get(target)===attempt)this.attempts.delete(target);}
    }
   }
 }).finally(()=>{this.inflight=null;});return this.inflight;}
}
