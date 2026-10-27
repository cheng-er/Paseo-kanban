import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {ControllerRpc} from '../server/controller-rpc.ts';

const denied='只能预览这一轮的结果文件和其中引用的文件';
async function fixture(){
 const f=await controllerFixture({tasks:true}),room=await f.service.create(f.spec),rpc=new ControllerRpc(f.service);
 room.append({event:'line_created',line_id:'L1',n:1,title:'预览测试',workdir:f.copy,tier:'照做'});
 room.append({event:'round_planned',line_id:'L1',round:1,role:'implementation',config:room.state.controller!.rules.tiers[0],brief:f.brief,text:'测试',create_key:'artifact-round',message_id:'artifact-round',main_digest:null,new_session:true});
 const root=path.join(f.copy,'DELIVERY.md');fs.writeFileSync(root,'# 交付\n[日志](logs/run.txt)\n![图片](image.png)\n`notes.md`\n');
 room.append({event:'round_checked',line_id:'L1',round:1,checks:[],verdict:null,result_path:root,report:'交付',elapsed_ms:1});
 const preview=(rel:string)=>rpc.artifact(room.id,'L1',1,rel);
 return {...f,room,rpc,root,preview};
}
test('WP8 artifact RPC previews only the recorded result and direct relative references, without ledger writes',async()=>{
 const f=await fixture();try{
  fs.mkdirSync(path.join(f.copy,'logs'));fs.writeFileSync(path.join(f.copy,'logs/run.txt'),'完整日志');fs.writeFileSync(path.join(f.copy,'notes.md'),'[二层](unlisted.txt)');fs.writeFileSync(path.join(f.copy,'unlisted.txt'),'秘密');
  const seq=f.room.state.lastSeq;assert.equal(typeof f.rpc.artifact,'function','artifact RPC exists');
  const r=f.preview('DELIVERY.md');assert.equal(r.ok,true,r.error??undefined);assert.match(r.file!.text!,/# 交付/);assert.deepEqual(r.file!.references,['logs/run.txt','notes.md']);
  assert.equal(f.preview('logs/run.txt').file!.text,'完整日志');assert.equal(f.preview('notes.md').ok,true);assert.equal(f.preview('unlisted.txt').error,denied);assert.equal(f.room.state.lastSeq,seq);
 }finally{f.cleanup();}
});
test('WP8 artifact RPC rejects traversal, absolute paths, streams and junction escapes',async()=>{
 const f=await fixture();try{
  const outside=path.join(f.home,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'secret.txt'),'秘密');fs.symlinkSync(outside,path.join(f.copy,'escape'),'junction');
  fs.writeFileSync(f.root,'[逃逸](escape/secret.txt)\n[缺失逃逸](escape/missing.txt)\n[穿越](../outside/secret.txt)\n`DELIVERY.md:stream`\n');
  for(const rel of ['../outside/secret.txt','escape/secret.txt','escape/missing.txt',path.join(outside,'secret.txt'),'DELIVERY.md:stream','C:secret.txt','\\\\server\\share\\secret.txt'])assert.equal(f.preview(rel).error,denied,rel);
  assert.deepEqual(f.preview('DELIVERY.md').file!.references,[]);
 }finally{f.cleanup();}
});
test('WP8 artifact text truncates at 256 KB without breaking UTF-8; image limit is 2 MB and other files give metadata',async()=>{
 const f=await fixture();try{
  fs.writeFileSync(f.root,'`long.txt` `small.png` `large.jpg` `archive.zip`');
  fs.writeFileSync(path.join(f.copy,'long.txt'),'文'.repeat(100000));fs.writeFileSync(path.join(f.copy,'small.png'),Buffer.alloc(2*1024*1024,1));fs.writeFileSync(path.join(f.copy,'large.jpg'),Buffer.alloc(2*1024*1024+1,1));fs.writeFileSync(path.join(f.copy,'archive.zip'),Buffer.from([0,1,2]));
  const text=f.preview('long.txt').file!;assert.equal(text.truncated,true);assert.ok(Buffer.byteLength(text.text!,'utf8')<=256*1024);assert.ok(!text.text!.includes('\uFFFD'));
  assert.match(f.preview('small.png').file!.dataUri!,/^data:image\/png;base64,/);assert.equal(f.preview('large.jpg').file!.dataUri,undefined);assert.equal(f.preview('large.jpg').file!.size,2*1024*1024+1);
  const archive=f.preview('archive.zip').file!;assert.equal(archive.kind,'other');assert.equal(archive.text,undefined);
 }finally{f.cleanup();}
});
test('WP8 artifact reports missing files and refuses an unchecked round',async()=>{
 const f=await fixture();try{
  assert.equal(f.preview('image.png').error,denied);fs.unlinkSync(f.root);assert.match(f.preview('DELIVERY.md').error??'',/文件不存在/);
  assert.equal(f.rpc.artifact(f.room.id,'L1',2,'DELIVERY.md').error,denied);
 }finally{f.cleanup();}
});
test('WP8 artifact resolves escaped Markdown and nested-result references, including after the preview cutoff',async()=>{
 const f=await fixture();try{
  fs.mkdirSync(path.join(f.copy,'results'));fs.writeFileSync(path.join(f.copy,'space name.txt'),'空格文件');
  const nested=path.join(f.copy,'results/REVIEW.md');fs.writeFileSync(nested,'正文'.repeat(140000)+'\n[文档](<../space%20name.txt> "标题")\n[再看][doc]\n[doc]: ../space%20name.txt\n');
  f.room.append({event:'round_checked',line_id:'L1',round:1,checks:[],verdict:null,result_path:nested,report:'终验',elapsed_ms:1});
  const r=f.preview('results/REVIEW.md');assert.equal(r.ok,true,r.error??undefined);assert.equal(r.file!.truncated,true);assert.deepEqual(r.file!.references,['space name.txt']);assert.equal(f.preview('space name.txt').file!.text,'空格文件');assert.equal(f.preview('DELIVERY.md').error,denied);
 }finally{f.cleanup();}
});
test('WP8 artifact reports read failures and refuses a result outside its copy',async()=>{
 const f=await fixture(),open=fs.openSync;try{
  fs.openSync=((file:any,...args:any[])=>{if(file===fs.realpathSync.native(f.root))throw Error('测试读取失败');return (open as any)(file,...args);}) as typeof fs.openSync;
  assert.match(f.preview('DELIVERY.md').error??'',/读取失败/);fs.openSync=open;
  const outside=path.join(f.home,'outside-result.md');fs.writeFileSync(outside,'副本外内容');f.room.append({event:'round_checked',line_id:'L1',round:1,checks:[],verdict:null,result_path:outside,report:'错误路径',elapsed_ms:1});assert.equal(f.preview('DELIVERY.md').error,denied);
 }finally{fs.openSync=open;f.cleanup();}
});



test('0.16.0 fix B05 only existing file-like references survive chunk boundaries',async()=>{
 const f=await fixture();try{
  fs.mkdirSync(path.join(f.copy,'logs'));fs.writeFileSync(path.join(f.copy,'logs/test.txt'),'ok');fs.writeFileSync(path.join(f.copy,'logs/te'),'partial');
  for(const name of ['commandReply','todo','npx tsc --noEmit','room-0.15.6'])fs.writeFileSync(path.join(f.copy,name),'not a reference');
  const prefix='`commandReply` `todo` `npx tsc --noEmit` `room-0.15.6` [missing](missing.txt)\n';
  const head='[日志](logs/te';fs.writeFileSync(f.root,prefix+'x'.repeat(65536-Buffer.byteLength(prefix)-Buffer.byteLength(head))+head+'st.txt)\n');
  assert.deepEqual(f.preview('DELIVERY.md').file!.references,['logs/test.txt']);
 }finally{f.cleanup();}
});
test('0.16.0 fix B06 hardlink results and references cannot be previewed',async()=>{
 const f=await fixture();try{
  const source=path.join(f.home,'private.txt');fs.writeFileSync(source,'private');fs.linkSync(source,path.join(f.copy,'linked.txt'));
  fs.writeFileSync(f.root,'`linked.txt`');assert.deepEqual(f.preview('DELIVERY.md').file!.references,[]);assert.equal(f.preview('linked.txt').error,'不能预览硬链接文件');
  fs.linkSync(f.root,path.join(f.copy,'result-hardlink.md'));assert.equal(f.preview('DELIVERY.md').error,'不能预览硬链接文件');
 }finally{f.cleanup();}
});

test('0.16.0 N1 oversized reference lines are skipped until newline, then scanning resumes',async()=>{
 const f=await fixture();try{
  for(const name of ['early.txt','late.txt','after.txt'])fs.writeFileSync(path.join(f.copy,name),'ok');
  fs.writeFileSync(f.root,'`early.txt` '+'x'.repeat(20*1024*1024)+' `late.txt`\n`after.txt`\n');
  assert.deepEqual(f.preview('DELIVERY.md').file!.references,['after.txt']);
 }finally{f.cleanup();}
});
test('0.16.0 N1 reference line limit is 64 KiB of UTF-8, not character count',async()=>{
 const f=await fixture();try{
  fs.writeFileSync(path.join(f.copy,'ok.txt'),'ok');
  fs.writeFileSync(f.root,'文'.repeat(22000)+' `ok.txt`');assert.deepEqual(f.preview('DELIVERY.md').file!.references,[]);
  fs.writeFileSync(f.root,'x'.repeat(65536-Buffer.byteLength(' `ok.txt`'))+' `ok.txt`');assert.deepEqual(f.preview('DELIVERY.md').file!.references,['ok.txt']);
 }finally{f.cleanup();}
});
