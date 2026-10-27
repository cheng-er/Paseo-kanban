/** Navigation intent only; business state remains the server's ledger projection. */
function channel(ttl=Infinity){
 const targets=new Map<string,{id:string;expires:number}>(),listeners=new Map<string,Set<(target:string|null)=>void>>();
 return {
  request(key:string,target:string){const set=listeners.get(key);if(set?.size){targets.delete(key);for(const listener of [...set])listener(target);}else targets.set(key,{id:target,expires:Date.now()+ttl});},
  clear(key:string){targets.delete(key);for(const listener of [...listeners.get(key)??[]])listener(null);},
  observe(key:string,listener:(target:string|null)=>void){
   const set=listeners.get(key)??new Set();set.add(listener);listeners.set(key,set);
   const target=targets.get(key);if(target){targets.delete(key);if(target.expires>Date.now())listener(target.id);}
   return ()=>{set.delete(listener);if(!set.size)listeners.delete(key);};
  },
 };
}
const panel=channel(),page=channel(),surface=channel(),agent=channel(10000);
// 0.16.0: button popovers lack host navigation; the registered surface supplies it.
export function openAgentFromButton(client:{openSurface:(id:string)=>void},host:string,id:string){client.openSurface('rooms');agent.request(host,id);}
export function observeButtonAgent(host:string,open:(id:string)=>void){return agent.observe(host,id=>{if(id)open(id);});}
export function requestPanelLine(host:string,room:string,line:string){panel.request(host+'|'+room,line);}
export function clearPanelLine(host:string,room:string){panel.clear(host+'|'+room);}
export function observePanelLine(host:string,room:string,listener:(line:string|null)=>void){return panel.observe(host+'|'+room,listener);}
/** 0.14.2: the line the standalone room page should open (phone). */
export function observePageLine(host:string,room:string,listener:(line:string|null)=>void){return page.observe(host+'|'+room,listener);}
/** 0.14.2: the room the standalone「讨论室」page should show next (phone, or a window under the 720 px breakpoint). */
export function observeSurfaceRoom(host:string,listener:(room:string)=>void){return surface.observe(host,room=>{if(room)listener(room);});}
/**
 * 0.14.4: the conversation the page was opened from, for its「回到对话」. Kept here, not in the page's state:
 * the page can be mounted underneath already, take the request, and then be mounted afresh by openSurface.
 */
const origins=new Map<string,{room:string;from:string}>();
export function surfaceOrigin(host:string,room:string):string|null{const o=origins.get(host);return o&&o.room===room?o.from:null;}
export function forgetSurfaceOrigin(host:string){origins.delete(host);}

type RoomOpener={openPanel(id:string,options:{workspaceId:string;agentId?:string;location?:'workspace'|'explorer'}):void;openSurface(id:string):void};
/**
 * 0.14.2: where「在讨论室里看」lands. Desktop: the panel beside the conversation. Phone: the standalone
 * room page. A panel tab on the phone is bound to the controller session, and once that session is
 * archived (room ended, controller replaced) the host keeps the tab as「This plugin panel is
 * unavailable.」— the plugin cannot close host tabs, so it never opens one there.
 * `compact` is the host's width breakpoint, not "phone": a narrow desktop window has no side-by-side
 * layout either (its explorer is a files-only overlay), so it gets the page too (checked 0.14.4).
 * `line`: a line to open, null to clear an earlier request, undefined to leave it as is.
 * `from`: the conversation the user clicked in, for the page's「回到对话」.
 */
export function openRoomView(client:RoomOpener,target:{host:string;room:string;agentId:string;workspaceId:string;compact:boolean;line?:string|null;from?:string}){
 const key=target.host+'|'+target.room,lines=target.compact?page:panel;
 if(target.line)lines.request(key,target.line);else if(target.line===null)lines.clear(key);
 if(target.compact){if(target.from)origins.set(target.host,{room:target.room,from:target.from});else origins.delete(target.host);surface.request(target.host,target.room);client.openSurface('rooms');}
 else client.openPanel('room-agent',{workspaceId:target.workspaceId,agentId:target.agentId,location:'explorer'});
}
