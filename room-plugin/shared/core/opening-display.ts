export interface OpeningDisplay {roomId:string;instructions:string;message:string}
const end='\n【开场说明结束】';
export function openingEnvelope(roomId:string,instructions:string){return `【讨论室开场说明 · ${roomId}】\n${instructions}${end}`;}
/** Transform presentation only; the original native user message remains intact. */
export function readOpeningDisplay(text:string):OpeningDisplay|null{
 const head=text.match(/^【讨论室开场说明 · ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})】\r?\n/i);if(!head)return null;
 const tail=text.indexOf(end,head[0].length);if(tail<0)return null;
 return {roomId:head[1],instructions:text.slice(head[0].length,tail),message:text.slice(tail+end.length).replace(/^\r?\n\r?\n/,'')};
}
