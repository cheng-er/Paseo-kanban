import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {finalizeEvent} from '../shared/core/record.ts';
import {guardSettings} from '../server/config.ts';import {URL} from 'node:url';
test('T708 first host message includes all four opening rules for native and ACP controllers',async()=>{
 for(const provider of ['claude','devin']){let now=Date.now();const f=await controllerFixture({clock:()=>now});try{
  const room=await f.service.create({...f.spec,firstMessage:'test start',controller:provider==='claude'?f.spec.controller:{source:'new',provider,model:'swe-2-max',thinking:null,mode:'bypass'}}),c=room.state.controller!,notice=c.notices[0];
  const sent:string[]=[],send=f.fake.send.bind(f.fake);f.fake.send=async(...args)=>{sent.push(args[1]);await send(...args);};f.fake.observed.add(c.agentId!);
  assert.equal((await f.service.deliver(room)).sent,false);now+=2000;assert.equal((await f.service.deliver(room)).sent,true);assert.equal(sent.length,1);const text=sent[0];assert.ok(notice);
  for(const pattern of [/plan set.*--file/,/plan enter/,/--phase/,/结束前.*(?:status|查.*状态)/,/不轮询/,/不睡眠/,/卡片和回执/,/不要读记忆库/,/D:\\Obsidian\\AIMemory/,/任何.*memory/,/全局指令.*本房间说明/])assert.match(text,pattern);
 }finally{f.cleanup();}}
});
test('T708 old controller-1 opening template stays unchanged while shared tiers replace legacy choices and the added template is at most 400 characters',async()=>{
 const f=await controllerFixture();try{
  const legacy=f.catalog.roles['controller-1'];assert.ok(legacy);const updated=f.catalog.roles.controller;const lf=(s:string)=>s.replaceAll("\r","");assert.ok(lf(updated).length-lf(legacy).length<=400);
  const oldDir=path.join(f.project,'old'),root=finalizeEvent({event:'room_created',kind:'controller',protocol:'controller-1',template:'room',template_version:1,prompt_version:1,short_name:'旧房间',project_dir:f.project,record_dir:oldDir,participants:[],settings:{guards:guardSettings(f.catalog.defaults),rebuild_max_chars:60000,required_sheet_sections:[]},plugin_version:'0.11.0'},'a'.repeat(8)+'-aaaa-aaaa-aaaa-'+ 'a'.repeat(12),1,new Date().toISOString());
  const room=f.store.create(oldDir,root);const expected=legacy.replaceAll('{{command}}',f.service.commandPath).replaceAll('{{room}}',room.id).replaceAll('{{rules}}',f.service.rulesText(await f.service.effectiveRules(room)));assert.equal((await f.service.introduction(room)),expected);
  assert.equal(fs.readFileSync(new URL('../templates/roles/controller-1.md',import.meta.url),'utf8'),legacy);
 }finally{f.cleanup();}
});
