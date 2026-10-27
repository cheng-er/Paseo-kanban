import test from 'node:test';import assert from 'node:assert/strict';
import {controllerFixture} from './helpers/controller-fixture.ts';
import {controllerRoomHarness} from './helpers/controller-room-harness.ts';
import {buildControllerView} from '../shared/core/controller-view.ts';

// F2-m8: on a narrow header the 总控 / 规则表 entries collapse to icon-only so the
// title keeps its width; on a wide layout they keep their labels.
test('F2-m8 narrow header iconises 总控 and 规则表',async()=>{
 const f=await controllerFixture();try{
  const room=await f.service.create(f.spec);
  const view=buildControllerView(room.state,room.events,undefined,f.service.health());
  const ui=controllerRoomHarness(view);
  ui.render(true);
  const ctrl=ui.find('Button',(p:any)=>p.a11yLabel==='总控');
  const rules=ui.find('Button',(p:any)=>p.testID==='controller-rules-open');
  assert.ok(ctrl&&rules,'both header actions must still be mounted');
  assert.equal(ctrl.props.label,undefined,'narrow: 总控 shows icon only');
  assert.equal(ctrl.props.icon,'MessageSquare');
  assert.equal(rules.props.label,undefined,'narrow: 规则表 shows icon only');
  assert.equal(rules.props.icon,'SlidersHorizontal');
  ui.render(false);
  assert.equal(ui.find('Button',(p:any)=>p.a11yLabel==='总控')!.props.label,'总控','wide: label back');
  assert.equal(ui.find('Button',(p:any)=>p.testID==='controller-rules-open')!.props.label,'规则表','wide: label back');
 }finally{f.cleanup();}
});
