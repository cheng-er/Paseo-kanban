import {newControllerRules} from '../../shared/core/controller.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { tempHome, FakeDaemon, until } from './fake.ts';
import { RoomStore, type Room, type RoomHooks } from '../../server/store.ts';
import { ControllerService } from '../../server/controller.ts';
import { loadCatalog } from '../../server/config.ts';

export async function controllerFixture(options:{clock?:()=>number;tasks?:boolean;hooks?:RoomHooks}={}) {
  const tmp = tempHome(), fake = new FakeDaemon(), store = new RoomStore(() => {}, options.hooks);
  fake.modelLists.claude = { models: [{ id: 'haiku', label: 'Haiku', thinkingOptions: [] }, { id: 'opus', label: 'Opus 5.5', thinkingOptions: ['high', 'xhigh'].map(id => ({ id, label: id })) }] };
  fake.modelLists.codex = { models: [{ id: 'gpt-6.1-sol', label: 'Sol', thinkingOptions: ['low', 'xhigh'].map(id => ({ id, label: id })) }] };
  fake.modelLists.devin = { models: [{ id: 'swe-2-max', label: 'SWE-2 Max' }] };
  const workspaceId = await fake.createWorkspace(tmp.project, 'main');
  const catalog = loadCatalog(fileURLToPath(new URL('../../', import.meta.url)));
  const tiers=newControllerRules().tiers;
  const service = new ControllerService({ adapter: fake, store, catalog, commandPath: path.join(tmp.home, 'discussion-room/bin/room-line.cmd'),clock:options.clock,tierSettings:async()=>tiers });
  service.recordsLoaded(); await service.restore();
  const spec = { ...(options.tasks === true ? {} : { tasks: false }), shortName: '总控测试', projectDir: tmp.project, workspaceId, recordDir: path.join(tmp.project, 'records'), controller: { source: 'new' as const, provider: 'claude', model: 'haiku', thinking: null, mode: 'bypassPermissions' } };
  const copy = path.join(tmp.home, 'copy'), brief = path.join(tmp.home, 'brief.md');
  fs.mkdirSync(copy); fs.writeFileSync(brief, '只在副本里写文件。');
  const sent = async (room: Room, roundIndex = -1, lineIndex = 0) => {
    const line = room.state.controller!.lines.at(lineIndex)!;
    await until(() => !!line.rounds.at(roundIndex)?.agentId);
    return { line, round: line.rounds.at(roundIndex)!, agentId: line.rounds.at(roundIndex)!.agentId! };
  };
  return { ...tmp, tiers, fake, store, catalog, service, spec, copy, brief, sent };
}
