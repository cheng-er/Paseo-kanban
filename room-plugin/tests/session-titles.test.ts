import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeDaemon, until } from './helpers/fake.ts';
import { loadCatalog } from '../server/config.ts';
import { RoomService } from '../server/engine.ts';

test('participant names stay distinguishable when a phone truncates the room title', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'room-session-titles-'));
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = root;
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ plugins: {} }));
  const catalog = loadCatalog(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  catalog.defaults.worker.tickMs = 15;
  catalog.defaults.worker.waitSliceMs = 50;
  const daemon = new FakeDaemon();
  const service = new RoomService({ adapter: daemon, catalog, log: () => {} });
  try {
    const room = service.createRoom({ template: 'room', shortName: '补充设计', projectDir: root, participants: [
      { provider: 'claude', model: null, mode: 'plan' },
      { provider: 'codex', model: null, mode: 'auto' },
    ] });
    service.start();
    service.act(room, 'start', { text: '测试各参与者会话的名称' }, 'session-title-test', null);
    await until(() => room.state.replies.length === 2, 5000, 'both participants answered');
    const names = room.state.participants.map(p => daemon.agents.get(p.agentId!)!.title);
    assert.deepEqual(names, ['Claude · [讨论室] 补充设计', 'Codex · [讨论室] 补充设计']);
    assert.notEqual(names[0].slice(0, 12), names[1].slice(0, 12));
    assert.notEqual(room.state.participants[0].agentId, room.state.participants[1].agentId);
  } finally {
    await service.stop();
    if (oldHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
