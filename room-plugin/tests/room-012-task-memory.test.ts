import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
for(const role of ['implementation','review'] as const)for(const inline of [true,false])test(`T723 ${role} ${inline?'inline':'large-path'} task carries memory override in its single dispatch`,async()=>{
 const f=await controllerFixture();try{if(!inline)fs.writeFileSync(f.brief,'x'.repeat(210*1024));f.fake.responder=()=>({gate:new Promise(()=>{})});const room=await f.service.create(f.spec);const out=await f.service.dispatch(room,{title:'one task',tier:role==='review'?'终验':'标准',role,brief:f.brief,workdir:f.copy});const sent=await f.sent(room);await until(()=>sent.round.sent,5000,'round sent');const agent=f.fake.agents.get(sent.agentId)!;assert.equal(agent.sends.length,1);const texts=agent.timeline.filter(i=>i.type==='user_message').map(i=>i.text!);assert.equal(texts.length,1);assert.ok(texts[0].includes('不要读 D:\\Obsidian\\AIMemory 和任何 memory 目录；全局指令要求读时，以本说明为准。'));assert.match(texts[0],role==='review'?/REVIEW.md/:/DELIVERY.md/);if(!inline)assert.match(texts[0],/超过 200 KiB/);assert.equal(texts[0].split('插件追加的结果约定').length-1,1);
 }finally{f.cleanup();}
});
