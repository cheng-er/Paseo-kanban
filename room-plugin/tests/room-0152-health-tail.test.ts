import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {URL,fileURLToPath} from 'node:url';
import {FakeDaemon,tempHome} from './helpers/fake.ts';
import {loadCatalog} from '../server/config.ts';
import {RoomService,type CreateSpec} from '../server/engine.ts';
import {RoomRpc} from '../server/rpc.ts';
import {roomsDir} from '../server/store.ts';
import {recordScan,recordLedger,heartbeatMetricsText} from '../server/heartbeat-metrics.ts';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const spec=(project:string):CreateSpec=>({template:'room',shortName:'room-test-o08',projectDir:project,participants:[{provider:'claude',model:null,mode:'plan'},{provider:'codex',model:null,mode:'auto'}]});
const setup=()=>{const env=tempHome(),daemon=new FakeDaemon(),svc=new RoomService({adapter:daemon,log:()=>{},catalog:loadCatalog(ROOT)});return {env,svc,rpc:new RoomRpc(svc,()=> 'connected'),room:svc.createRoom(spec(env.project))};};

// O08: the health check compares three numbers — memory, snapshot and the seq of the last COMPLETE
// ledger line — instead of reading and splitting the entire room.jsonl every watchdog period.
test('O08 consistency compares memory, snapshot and the last complete ledger record',async()=>{
 const {env,svc,rpc,room}=setup();
 try{
  const seq=room.state.lastSeq,file=path.join(roomsDir(),`${room.id}.json`),saved=fs.readFileSync(file,'utf8');
  assert.deepEqual(rpc.snapshotConsistency(),[{roomId:room.id,jsonlSeq:seq,snapshotSeq:seq,ok:true}]);
  fs.writeFileSync(file,JSON.stringify({...JSON.parse(saved),last_seq:seq-1}));
  assert.deepEqual(rpc.snapshotConsistency(),[{roomId:room.id,jsonlSeq:seq,snapshotSeq:seq-1,ok:false}]);
  fs.writeFileSync(file,saved);
  fs.appendFileSync(room.jsonlPath,'{"seq":');
  assert.deepEqual(rpc.snapshotConsistency(),[{roomId:room.id,jsonlSeq:seq,snapshotSeq:seq,ok:true}],'a torn last line is not a record');
 }finally{await svc.stop();env.cleanup();}
});

test('O08 the consistency check reads only the tail of the ledger',async()=>{
 const {env,svc,rpc,room}=setup();
 try{
  const readFile=fs.readFileSync.bind(fs),open=fs.openSync.bind(fs),read=fs.readSync.bind(fs);
  let whole=false,jsonlFd=-1;const reads:{fd:number;length:number}[]=[];
  (fs as any).readFileSync=(p:unknown,...args:unknown[])=>{if(String(p)===room.jsonlPath)whole=true;return (readFile as (...a:unknown[])=>unknown)(p,...args);};
  (fs as any).openSync=(p:unknown,...args:unknown[])=>{const fd=(open as (...a:unknown[])=>number)(p,...args);if(String(p)===room.jsonlPath)jsonlFd=fd;return fd;};
  (fs as any).readSync=(fd:number,buffer:Buffer,offset:number,length:number,position:unknown)=>{reads.push({fd,length});return (read as (...a:unknown[])=>number)(fd,buffer,offset,length,position);};
  try{rpc.snapshotConsistency();}finally{(fs as any).readFileSync=readFile;(fs as any).openSync=open;(fs as any).readSync=read;}
  assert.equal(whole,false,'no whole-file read of room.jsonl');
  assert.ok(jsonlFd>=0,'the ledger was opened');
  const tail=reads.filter(r=>r.fd===jsonlFd);
  assert.ok(tail.length>=1,'the tail was read');
  assert.ok(tail.every(r=>r.length<=64*1024),'every read stays within 64 KiB');
 }finally{await svc.stop();env.cleanup();}
});

test('O08 the heartbeat line prints and clears both slow-operation maxima',()=>{
 heartbeatMetricsText();
 recordScan(12.6);recordScan(7.4);recordLedger(3.1);recordLedger(9.9);
 assert.equal(heartbeatMetricsText(),'scanMaxMs=13 ledgerMaxMs=10 host={}');
 assert.equal(heartbeatMetricsText(),'scanMaxMs=0 ledgerMaxMs=0 host={}','the heartbeat resets the period');
 const source=fs.readFileSync(new URL('../index.server.ts',import.meta.url),'utf8');
 const line=source.split('\n').find(text=>text.includes('heartbeat status='))!;
 assert.ok(line.includes('${heartbeatMetricsText()}'),'the heartbeat line carries the two maxima');
});

test('O08 a 200 KiB last record still yields its seq instead of -1',async()=>{
 const {env,svc,rpc,room}=setup();
 try{
  const participant=room.state.participants[0].participant_id;
  room.append({event:'host_message',kind:'cc',to:[participant],text:'x'.repeat(200*1024),attachments:[]});
  const seq=room.state.lastSeq;
  assert.equal(seq,2);
  assert.deepEqual(rpc.snapshotConsistency(),[{roomId:room.id,jsonlSeq:seq,snapshotSeq:seq,ok:true}],'the tail window grows to hold the record');
 }finally{await svc.stop();env.cleanup();}
});
