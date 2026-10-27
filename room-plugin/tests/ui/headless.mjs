// Disposable headless CDP harness. Same page operations as the 0.9/0.10 harness.
// Start the browser with --headless and --user-data-dir under room-0.11-test.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import {spawnSync} from 'node:child_process';
const args=process.argv.slice(2),option=(key,fallback)=>args.includes(key)?args[args.indexOf(key)+1]:fallback;
const ROOT=path.resolve(option('--root',process.env.ROOM_TEST_ROOT??'D:/CCSwitch/RemoteAgent/room-0.11-test'));
const PORT=Number(option('--port',process.env.ROOM_TEST_PORT??6899)),CDP=Number(option('--cdp-port',process.env.ROOM_CDP_PORT??9229));
if(![PORT,CDP].every(p=>Number.isInteger(p)&&p>0&&p<65536))throw Error('Invalid harness ports');
const privacy=JSON.parse(fs.readFileSync(path.join(ROOT,'headless-r5-privacy.json'),'utf8'));
const proof=spawnSync(process.execPath,[path.join(ROOT,'check-profile-r5.cjs'),privacy.profile],{windowsHide:true,encoding:'utf8'});
if(proof.status!==0) { spawnSync('powershell.exe',['-NoProfile','-File',path.join(ROOT,'stop-headless-r5.ps1')],{windowsHide:true}); throw Error('STOP: browser account content check failed'); }
if(!privacy.passed)throw Error('Browser privacy approval missing');
const home=path.resolve(process.env.PASEO_HOME??'');
if(!home.startsWith(path.resolve(ROOT)+path.sep)||JSON.parse(fs.readFileSync(path.join(home,'config.json'),'utf8')).daemon.listen!=='127.0.0.1:'+PORT)throw Error('Isolated test home required');
const targets=await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json();
const target=targets.find(t=>t.type==='page'&&t.url.startsWith('http://106.75.251.99/'))??targets.find(t=>t.type==='page'&&t.url.startsWith('file:///'))??targets.find(t=>t.type==='page'&&t.url==='about:blank');if(!target)throw Error('Owned headless page missing');
const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
let seq=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timeout'));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Page.bringToFront');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function js(expression){const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
const vis=`sel=>[...document.querySelectorAll(sel)].find(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';})`;
const sel=c=>c.testID?`[data-testid="${c.testID}"]`:c.selector;
async function click(selector){const r=await js(`(()=>{const e=(${vis})(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);if(!r)return {clicked:false};await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',clickCount:1});return {clicked:true};}
let width=1182,height=860,theme='light';
async function bounds(c){width=c.width??1182;height=c.height??860;await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await sleep(1200);return {width,height};}
await bounds({});
const ops={
  eval:c=>js(c.js),
  async load(c){await cdp('Page.navigate',{url:c.url});await sleep(1800);return {loaded:true};},
  async pair(){const {connect}=await import('../../tools/lib.mjs');const raw=await connect('room-test-headless-pair');try{const offer=await raw.getDaemonPairingOffer({});const i=offer.url?.indexOf('#offer=');if(i==null||i<0)throw Error('Pairing offer missing');await cdp('Page.navigate',{url:'http://106.75.251.99/'+offer.url.slice(i)});await sleep(3500);return {paired:true};}finally{await raw.close();}},
  async navigate(c){await js(`history.pushState({},'',${JSON.stringify(c.path)});dispatchEvent(new PopStateEvent('popstate'));true`);return {route:c.path};},
  async status(){return {url:await js(`location.href.replace(/#.*$/,'#<redacted>')`),bounds:{width,height},theme};},
  async wait(c){await sleep(c.ms);return {waited:c.ms};},
  async waitFor(c){const end=Date.now()+(c.timeoutMs??30000);while(Date.now()<end){if(await js(`Boolean((${vis})(${JSON.stringify(sel(c))}))`))return {found:true};await sleep(300);}return {found:false};},
  async waitText(c){const end=Date.now()+(c.timeoutMs??30000);while(Date.now()<end){if(await js(`document.body.innerText.includes(${JSON.stringify(c.text)})`))return {found:true};await sleep(300);}return {found:false};},
  click:c=>click(sel(c)),
  async clickText(c){const selector=await js(`(()=>{const e=[...document.querySelectorAll('[role="button"],button,a,[tabindex]')].filter(e=>e.innerText?.trim()===${JSON.stringify(c.text)})[${c.index??0}];if(!e)return null;e.setAttribute('data-headless-click','1');return '[data-headless-click="1"]';})()`);const result=selector?await click(selector):{clicked:false};await js(`document.querySelectorAll('[data-headless-click]').forEach(e=>e.removeAttribute('data-headless-click'));true`);return result;},
  focus:c=>js(`(()=>{const e=(${vis})(${JSON.stringify(sel(c))});if(!e)return false;e.focus();return true;})()`),
  async fill(c){return js(`(()=>{const host=(${vis})(${JSON.stringify(sel(c))});const e=host?.matches('input,textarea')?host:host?.querySelector('input,textarea');if(!e)return {filled:false};e.focus();const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(c.text??'')});e.dispatchEvent(new Event('input',{bubbles:true}));return {filled:true};})()`);},
  async type(c){await cdp('Input.insertText',{text:c.text});return {typed:c.text.length};},
  async key(c){const key=c.key==='Esc'?'Escape':c.key==='Return'?'Enter':c.key;for(let n=0;n<(c.repeat??1);n++){await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:{Escape:27,Enter:13,Tab:9,ArrowDown:40,ArrowUp:38}[key]??0});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code:key});}return {key};},
  bounds,
  async emulate(c){return bounds(c.width?c:{width:1182,height:860});},
  async theme(c){theme=c.theme;await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});await sleep(1000);return {theme,dark:theme==='dark'};},
  async screenshot(c){await sleep(350);const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const target=path.resolve(c.dir??path.join(ROOT,'screenshots'),`${c.name}.png`);const pluginVerify=path.resolve(fileURLToPath(new URL('../../verify/0.11',import.meta.url)));if(!target.startsWith(path.resolve(ROOT)+path.sep)&&!target.startsWith(pluginVerify+path.sep))throw Error('Screenshot outside owned output');fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,Buffer.from(r.data,'base64'));return {file:target,width,height};},
  async reload(){await cdp('Page.reload');await sleep(2500);return {reloaded:true};},
  async quit(){setTimeout(()=>{ws.close();server.close();},100);return {quitting:true};},
};
const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;let out;try{const c=JSON.parse(body||'{"op":"status"}');if(!ops[c.op])throw Error('Unknown operation');out={ok:true,result:await ops[c.op](c)};}catch(e){out={ok:false,error:e.message};}res.setHeader('Content-Type','application/json');res.end(JSON.stringify(out));});
// Test-only browser transport: the isolated daemon accepts CLI handshakes but
// rejects web Origins. This bridge forwards only /ws to the fixed test port,
// removing Origin as the CLI does. It never forwards to another host or port.
server.on('upgrade',(req,socket,head)=>{
  if(req.url!=='/ws'){socket.destroy();return;}
  const upstream=net.connect(PORT,'127.0.0.1',()=>{
    const headers=Object.entries(req.headers).filter(([key])=>key!=='origin'&&key!=='host').map(([key,value])=>`${key}: ${value}`).join('\r\n');
    upstream.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\n${headers}\r\n\r\n`);if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);
  });
  upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
});
server.listen(0,'127.0.0.1',()=>{fs.writeFileSync(path.join(ROOT,'harness-port.txt'),String(server.address().port));console.log('Headless control ready; isolated '+PORT);});
