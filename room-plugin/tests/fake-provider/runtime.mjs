// Execute the fake session in its own process with the host's session identity environment.
import {createEngine} from './index.server.ts';
import {PROVIDER_CAPABILITIES} from '@getpaseo/plugin/server/provider';

if(!process.send)throw Error('假运行进程必须由 provider 经 IPC 启动');
const engine=createEngine(PROVIDER_CAPABILITIES);
engine.onEvent(event=>{if(process.connected)process.send(event);});
let closing=false;
async function close(){if(closing)return;closing=true;await engine.close();if(process.connected)process.disconnect();}
process.on('disconnect',()=>{void close();});
process.on('message',async input=>{
  try{
    await engine.send(input);
    if(input.type==='session.close')await close();
  }catch(error){
    if(process.connected)process.send({type:'session.runtime_failed',sessionId:input.sessionId,error:{message:error.message??String(error)}});
    await close();
  }
});
