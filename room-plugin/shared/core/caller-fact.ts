import type {RoomEvent} from './record.ts';
export function callerFact(events:RoomEvent[],commandId:string|null|undefined):boolean|null{const event=commandId?events.find(e=>e.event==='command_accepted'&&e.command_id===commandId):undefined;return event?.event==='command_accepted'&&typeof event.caller_checked==='boolean'?event.caller_checked:null;}
export function callerLabel(checked:boolean|null|undefined):string{return checked===true?'调用方已核对':checked===false?'调用方未核对':'旧记录未核对';}
