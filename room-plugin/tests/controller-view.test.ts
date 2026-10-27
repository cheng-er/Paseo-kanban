import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { buildControllerView } from '../shared/core/controller-view.ts';

test('R510: dispatch cards preserve historical round parameters and do not hide a second round of the same line', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), config = room.state.controller!.rules.tiers[1];
    for (const n of [1,2]) room.append({event:'line_created',line_id:`L${n}`,n,title:`任务 ${n}`,workdir:`${f.copy}${n}`,tier:'复杂'});
    for (const [id,n,tier] of [['L1',1,'复杂'],['L2',1,'标准'],['L1',2,'终验']] as const) room.append({event:'round_planned',line_id:id,round:n,role:n===2?'review':'implementation',config:{...config,name:n===2?'终验':'标准'},brief:f.brief,requested_tier:tier,note:'本轮补充',text:'任务',create_key:`${id}-${n}`,message_id:`msg-${id}-${n}`,main_digest:null,new_session:true});
    room.append({event:'round_aborted',line_id:'L1',round:2,agent_id:null,reason:'实际模型不符'});
    const view = buildControllerView(room.state,room.events,undefined,f.service.health());
    const cards = view.conversation.filter(e=>e.kind==='dispatch');
    assert.equal(cards.length,2);
    assert.deepEqual(cards[0].roundRefs,[{lineId:'L1',n:1},{lineId:'L2',n:1}]);
    assert.deepEqual(cards[1].roundRefs,[{lineId:'L1',n:2}]);
    assert.equal(view.lines[0].rounds[0].requestedTier,'复杂');
    assert.equal(view.lines[0].current!.requestedTier,'终验');
    assert.equal(view.lines[0].current!.note,'本轮补充');
    assert.equal(view.lines[0].current!.sent,false);
    assert.equal(view.lines[0].current!.aborted,'实际模型不符');
    assert.equal(f.fake.readCalls.length,0);
  } finally {f.cleanup();}
});

test('R510: legacy controller plans without optional display fields retain their recorded tier', async () => {
  const f=await controllerFixture();
  try {
    const room=await f.service.create(f.spec), config=room.state.controller!.rules.tiers[1];
    room.append({event:'line_created',line_id:'L1',n:1,title:'旧记录',workdir:f.copy,tier:'复杂'});
    room.append({event:'round_planned',line_id:'L1',round:1,role:'implementation',config,brief:f.brief,text:'任务',create_key:'old',message_id:'old-msg',main_digest:null,new_session:true});
    const round=buildControllerView(room.state,room.events,undefined,f.service.health()).lines[0].current!;
    assert.equal(round.requestedTier,'复杂'); assert.equal(round.note,'');
  } finally {f.cleanup();}
});
