import test from 'node:test';
import assert from 'node:assert/strict';
import { controllerFixture } from './helpers/controller-fixture.ts';
import { ControllerRpc } from '../server/controller-rpc.ts';

test('0.13.2 C09 面板绑定轮询只核对绑定，不再构建随后被丢弃的完整视图', async () => {
  const f = await controllerFixture();
  try {
    const room = await f.service.create(f.spec), rpc = new ControllerRpc(f.service);
    const agentId = room.state.controller!.agentId!, workspaceId = room.state.controller!.workspaceId!;
    let lists = 0; const list = f.fake.listAgents.bind(f.fake);
    f.fake.listAgents = async () => { lists++; return list(); };
    const r = await rpc.panel({ agentId, workspaceId });
    assert.equal(r.binding?.roomId, room.id); assert.equal(r.binding?.role, 'controller'); assert.equal(r.error, null);
    assert.equal(r.view, null, '房间视图只由 room.get 取一次');
    assert.equal(lists, 1, '一次核对只取一次会话列表');
  } finally { f.cleanup(); }
});
