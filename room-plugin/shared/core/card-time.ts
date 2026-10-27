/** Cards render in the device's own zone so they agree with the chat timestamps on the same screen. */
export function cardRecordedTime(ts:string,timezone?:string):string {
 const date=new Date(ts);
 if(!Number.isFinite(date.getTime()))throw Error('卡片记录时间无效');
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
 return parts.filter(part=>part.type==='hour'||part.type==='minute').map(part=>part.value).join(':');
}
