import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
test('T751 rework changes provider with one durable actual receipt and selects last implementation',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),first=await f.service.dispatch(room,{title:'switch',tier:'照做',brief:f.brief,workdir:f.copy});
 const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');
 const second=await f.service.rework(room,impl.line.id,f.brief,false,'change-provider','复杂');const s2=await f.sent(room);assert.notEqual(s2.agentId,impl.agentId);await until(()=>!!s2.round.receipt?.actual);assert.equal(s2.round.receipt!.actual!.provider,'codex');assert.equal(s2.round.receipt!.actual!.displayName,'Sol');
 await until(()=>f.fake.agents.get(s2.agentId)!.status==='idle');
 const review=await f.service.review(room,impl.line.id,f.brief);const rv=await f.sent(room);await until(()=>f.fake.agents.get(rv.agentId)!.status==='idle');
 const third=await f.service.rework(room,impl.line.id,f.brief,false,'after-review');const s3=await f.sent(room);assert.equal(s3.agentId,s2.agentId);assert.equal(s3.round.receipt?.requested.tier,'复杂');assert.equal(s3.round.receipt?.session,'原会话');
 }finally{f.cleanup();}
});
test('T751 failed config apply leaves a durable target but no start; replay verifies before send',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),first=await f.service.dispatch(room,{title:'config',tier:'复杂',brief:f.brief,workdir:f.copy});const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');
 const tier=f.tiers.find(t=>t.alias==='复杂')!;tier.thinking='low';let failure=true;const apply=f.fake.applyConfig.bind(f.fake);f.fake.applyConfig=async(...args)=>{if(failure){failure=false;throw Error('config timeout');}return apply(...args);};
 const out=await f.service.rework(room,impl.line.id,f.brief,false,'apply-once');assert.equal(out.status,'dispatching');const line=room.state.controller!.lines[0],round=line.rounds[1];await until(()=>room.events.some(e=>e.event==='round_dispatch_unknown'&&e.line_id===line.id&&e.round===round.n));assert.equal(round.config.thinking,'low');assert.equal(round.startedAt,null);assert.equal(round.sent,false);
 await f.service.ensureRound(room,line,round);assert.equal(round.sent,true);assert.equal(round.receipt?.actual?.thinking,'low');assert.equal(line.rounds.length,2);assert.equal(f.fake.agents.get(impl.agentId)!.sends.length,2);
 }finally{f.cleanup();}
});
test('T751 restart retains review role and explicit missing default never silently substitutes',async()=>{
 const f=await controllerFixture();try{const room=await f.service.create(f.spec),first=await f.service.dispatch(room,{title:'review',tier:'照做',brief:f.brief,workdir:f.copy});const impl=await f.sent(room);await until(()=>f.fake.agents.get(impl.agentId)!.status==='idle');
 room.state.controller!.rules.defaultReviewTier='missing';await assert.rejects(f.service.review(room,impl.line.id,f.brief),/默认终验档不存在/);room.state.controller!.rules.defaultReviewTier='终验';
 const review=await f.service.review(room,impl.line.id,f.brief);const rv=await f.sent(room);await until(()=>f.fake.agents.get(rv.agentId)!.status==='idle');const line=room.state.controller!.lines[0],r=line.rounds.at(-1)!;room.append({event:'round_interrupted',line_id:line.id,round:r.n,action:'gap',elapsed_ms:0});
 const restart=await f.service.restart(room,line.id,'review-restart');const rs=await f.sent(room);assert.notEqual(rs.agentId,rv.agentId);assert.equal(line.rounds.at(-1)!.role,'review');assert.equal(line.rounds.at(-1)!.brief,f.brief);
 }finally{f.cleanup();}
});
