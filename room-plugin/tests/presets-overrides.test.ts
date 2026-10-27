import test from 'node:test';
import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {until} from './helpers/fake.ts';
import {DEFAULT_PROVIDER_POLICY} from '../shared/core/provider-policy.ts';

test('0.18 presets: four commands validate exact model and thinking overrides before freezing a round',async()=>{
 for(const command of ['dispatch','rework','restart','review']){
  const f=await controllerFixture();try{
   f.fake.modelLists.codex!.models!.push({id:'chosen',label:'Chosen',thinkingOptions:[{id:'low',label:'Low'}]});
   const room=await f.service.create(f.spec);let line:string|null=null;
   if(command!=='dispatch'){
    await f.service.dispatch(room,{title:'original',tier:'复杂',brief:f.brief,workdir:f.copy});
    const sent=await f.sent(room);await until(()=>sent.round.sent&&f.fake.agents.get(sent.agentId)!.status==='idle');line=sent.line.id;
    if(command==='restart')await f.service.stop(room,line);
   }
   const base={roomId:room.id,callerId:room.state.controller!.agentId!,command,line,options:{title:'override',tier:'复杂',brief:f.brief,workdir:f.copy,model:'chosen',thinking:'low',fast:true}};
   (f.service as any).providerPolicy=async()=>({...DEFAULT_PROVIDER_POLICY,codex:{...DEFAULT_PROVIDER_POLICY.codex,taskModels:['gpt-6.1-sol','chosen']}});
   const before=room.state.controller!.lines.reduce((n,l)=>n+l.rounds.length,0);
   const excluded=await f.service.command({...base,requestId:command+'-excluded',options:{...base.options,model:'excluded'}});
   assert.equal(excluded.ok,false,command);assert.equal(excluded.error,'excluded 不在执行可用清单：请换档位，或请主持人在「任务台设置」设置里加入');
   const invalid=await f.service.command({...base,requestId:command+'-bad-thinking',options:{...base.options,thinking:'unsupported'}});
   assert.equal(invalid.ok,false,command);assert.match(invalid.error!,/思考强度/);
   assert.equal(room.state.controller!.lines.reduce((n,l)=>n+l.rounds.length,0),before);
   const accepted=await f.service.command({...base,requestId:command+'-ok'});assert.equal(accepted.ok,true,accepted.error??command);
   const round=room.state.controller!.lines[0].rounds.at(-1)!;
   assert.equal(round.config.model,'chosen');assert.equal(round.config.thinking,'low');assert.equal(round.config.fast,true);
   assert.deepEqual(round.config.overrides,{model:'chosen',thinking:'low',fast:true});
   assert.equal(round.requestedTier,'复杂');assert.deepEqual(round.receipt!.effective.overrides,round.config.overrides);
  }finally{f.cleanup();}
 }
});
test('0.18 presets: explicit no-fast overrides a fast preset and excluded models keep the exact error text',async()=>{
 const f=await controllerFixture();try{
  const selected=f.tiers.find(t=>t.alias==='复杂')!;selected.fast=true;
  const room=await f.service.create(f.spec);
  (f.service as any).providerPolicy=async()=>({codex:{controller:true,task:true,controllerReason:'',taskReason:'',taskModels:['gpt-6.1-sol']}});
  await assert.rejects(f.service.dispatch(room,{title:'reject',tier:'复杂',brief:f.brief,workdir:f.copy,model:'excluded'}),{message:'excluded 不在执行可用清单：请换档位，或请主持人在「任务台设置」设置里加入'});
  await f.service.dispatch(room,{title:'no-fast',tier:'复杂',brief:f.brief,workdir:f.copy,fast:false});
  const round=room.state.controller!.lines[0].rounds[0];assert.equal(round.config.fast,false);assert.equal(round.config.thinking,selected.thinking);assert.equal(round.config.model,selected.model);
 }finally{f.cleanup();}
});
