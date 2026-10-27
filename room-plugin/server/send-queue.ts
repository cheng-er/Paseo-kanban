/** Serializes sends to one session, including concurrent host and notice calls. */
export class SendQueue {
  private tails=new Map<string,Promise<unknown>>();
  async run<T>(agentId:string,send:()=>Promise<T>):Promise<T>{
    const previous=this.tails.get(agentId)??Promise.resolve();
    // A failed operation must reject its caller, while releasing the next slot.
    const pending=previous.then(send,send);
    this.tails.set(agentId,pending);
    try{return await pending;}finally{if(this.tails.get(agentId)===pending)this.tails.delete(agentId);}
  }
}
