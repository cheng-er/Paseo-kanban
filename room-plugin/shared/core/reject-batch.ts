/** Each rejection pins the sequence acknowledged by the previous decision. */
export async function rejectBatch(ids:string[],baseSeq:number,reject:(id:string,seq:number)=>Promise<boolean>,lastSeq:()=>number|null):Promise<string[]>{
 let seq=baseSeq;
 for(let index=0;index<ids.length;index++){
  if(!await reject(ids[index],seq))return ids.slice(index);
  const next=lastSeq();
  if(!Number.isSafeInteger(next)||next!<=seq)return ids.slice(index+1);
  seq=next!;
 }
 return [];
}
