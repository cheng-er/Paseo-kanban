import {assertContractVersion} from './shared/version.ts';
import {requestResultRpc,controllerCreateResultRpc,controllerRequestRpc,retryDerivedRpc} from './shared/contracts.ts';
import {verifiedView} from './server/view-revision.ts';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { randomUUID } from 'node:crypto';
import { WorkerConnection, paseoHome } from './server/adapter/connection.ts';
import { InjectingAdapter, PaseoAdapter } from './server/adapter/paseo.ts';
import { loadCatalog } from './server/config.ts';
import { PLUGIN_VERSION, RoomService } from './server/engine.ts';
import { RoomRpc } from './server/rpc.ts';
import { ControllerService,SettingsSnapshot } from './server/controller.ts';
import { ControllerEngine } from './server/controller-engine.ts';
import { ControllerRpc } from './server/controller-rpc.ts';
import { ensureLineCommand } from './server/line-command.ts';
import {controllerSettings} from './shared/controller-settings.ts';
import {controllerSettingsValidateRpc} from './shared/contracts.ts';
import { controllerEntriesRpc,controllerCreateRpc, controllerOptionsRpc, controllerPanelRpc, controllerActRpc, controllerDetailRpc, controllerArtifactRpc,controllerPreviewRpc, whoRpc, lineRpc } from './shared/contracts.ts';
import { actRpc, archiveRpc, catalogRpc, CONTRACT_VERSION, createRpc, draftClearRpc, draftGetRpc, draftPutRpc, exportRpc, getRpc, healthRpc, listRpc, modelsRpc, packageRpc, previewRpc, progressRpc, reopenRpc } from './shared/contracts.ts';
import { sessions } from './shared/core/state.ts';
import type {PaseoApi} from '@getpaseo/client';
import {TimelineOutbox} from './server/timeline-outbox.ts';
import {heartbeatMetricsText,recordHost,startEventLoopProbe,hostCallCounts} from './server/heartbeat-metrics.ts';
import {RoomSkillInstaller} from './server/skill-install.ts';
import {roomSkillRpc} from './shared/contracts.ts';

// Exactly these six events; no session_open hook (§3).
const EVENTS = ['agent.turn_started', 'agent.turn_ended', 'agent.permission_requested', 'agent.permission_resolved', 'agent.created', 'agent.archived'] as const;
const HEARTBEAT_MS = 5 * 60_000;

import {readSessionPreferences,writeSessionPreferences} from './server/session-preferences.ts';
import {sessionPreferencesRpc} from './shared/contracts.ts';
export default function contribute(server: PluginServerContext) {
  server.registerSettings(controllerSettings);
  const handle:typeof server.handle=(contract,handler)=>server.handle(contract,(input,ctx)=>{
    if(contract.name!=='room.health')assertContractVersion((input as {contractVersion?:number}).contractVersion);
    return handler(input,ctx);
  });
  const instance = randomUUID().slice(0, 8);
  const startedAt = new Date().toISOString();
  const log = (line: string) => console.log(`[worker ${instance} pid=${process.pid}] ${line}`);
  const connection = new WorkerConnection(log);
  const lagProbe=startEventLoopProbe(log);
  const received: Record<string, number> = {};
  let lastEventAt: string | null = null;
  log(`worker started, daemon ${connection.url}`);

  const catalog = loadCatalog();
  const skills = new RoomSkillInstaller(catalog.pluginDir,{log});skills.run('install');
  handle(roomSkillRpc,input=>skills.run(input.action));
  for (const [id, error] of Object.entries(catalog.templateErrors)) log(`template ${id} refused: ${error}`);
  if (catalog.capabilitiesError) log(`capability table refused: ${catalog.capabilitiesError}`);

  let service: RoomService;
  const paseoAdapter = new PaseoAdapter(connection,{log});
  const adapter = new InjectingAdapter(paseoAdapter, () => catalog.defaults.debug.injectSendError, messageId => {
    for (const room of service.store.rooms.values()) {
      const seq = room.state.byMessageId[messageId];
      if (seq !== undefined) return room.state.participants.find(p => p.participant_id === room.state.dispatches[seq].participantId)?.label ?? null;
    }
    return null;
  });
  service = new RoomService({ adapter, log, catalog });
  const readControllerSettings=async()=>{const result=await connection.raw.invokePluginRpc("discussion-room","settings.controllers.read",{}) as {status:string;values?:unknown;error?:string};if(result.status!=="ready")throw Error(result.error??"读不到厂家设置");return controllerSettings.schema.parse(result.values);};
  const settingsSnapshot=new SettingsSnapshot(readControllerSettings);
  const controller = new ControllerService({ adapter: paseoAdapter, store: service.store, catalog, commandPath: ensureLineCommand(paseoHome(), catalog.pluginDir),providerPolicy:async fresh=>(await settingsSnapshot.get(fresh)).providers,tierSettings:async fresh=>(await settingsSnapshot.get(fresh)).tiers });
  const controllerEngine = new ControllerEngine(controller);
  const controllerRpc = new ControllerRpc(controller);
  handle(controllerSettingsValidateRpc,async input=>{settingsSnapshot.invalidate();controller.invalidateViewSettings();if(input.invalidateOnly)return {ok:true,error:null};try{await controller.validateSettings(input.values);return {ok:true,error:null};}catch(error){return {ok:false,error:error instanceof Error?error.message:String(error)};}finally{settingsSnapshot.invalidate();controller.invalidateViewSettings();}});
  const rpc = new RoomRpc(service, () => connection.status, controllerRpc);
  let cardApi:PaseoApi|null=null;
  const outbox=new TimelineOutbox(service.store,async(agentId,card)=>{
    if(!cardApi)throw Error('等待插件宿主上下文');
    const timeline=cardApi.agents.ref(agentId).timeline;
    if(typeof timeline.append!=='function')throw Error('宿主不支持讨论室卡片');
    recordHost('timeline.append');
    return timeline.append({type:'plugin',id:card.id,kind:'room-card',version:1,data:JSON.parse(JSON.stringify(card.data))});
  },log,async()=>{
    if(!cardApi||!paseoAdapter.connected())return null;
    const agents=await paseoAdapter.listAgents();
    return new Set([...agents.values()].filter(agent=>!agent.archivedAt).map(agent=>agent.id));
  });
  const projection=setInterval(()=>{void outbox.flush().catch(error=>log(`card projection failed: ${String(error)}`));},2000);projection.unref();
  connection.onStatus(status => { if (status === 'connected') service.kick(); });
  service.start(); controller.recordsLoaded();
  void connection.start().then(() => controllerEngine.start()).catch(error => controller.reportError(error));

  const count = (name: string) => { received[name] = (received[name] ?? 0) + 1; lastEventAt = new Date().toISOString(); };
  const removers = [
    server.on('agent.turn_started', (event,ctx) => {cardApi=ctx.paseo; outbox.observeActivity(event.agent.id); count(EVENTS[0]); paseoAdapter.observeTurn(event.agent.id); service.onTurnStarted(event.agent.id, event.turnId); void controllerEngine.tick().catch(error => controller.reportError(error)); }),
    // R238: the turn id lets a native turn be read back; the status is refreshed at once (§8.2.6).
    server.on('agent.turn_ended', (event,ctx) => {cardApi=ctx.paseo; outbox.observeActivity(event.agent.id); count(EVENTS[1]); paseoAdapter.observeTurn(event.agent.id); void service.onTurnEnded(event.agent.id, event.turnId ?? null); void controller.onTurnEnded(event.agent.id, event.turnId ?? null).then(() => controllerEngine.tick()).catch(error => controller.reportError(error)); }),
    server.on('agent.permission_requested', (event,ctx) => {cardApi=ctx.paseo; outbox.observeActivity(event.agent.id); count(EVENTS[2]); service.onPermission(event.agent.id, { id: event.request.id, name: event.request.name, kind: event.request.kind, title: event.request.title ?? null }, null); }),
    server.on('agent.permission_resolved', (event,ctx) => {cardApi=ctx.paseo; outbox.observeActivity(event.agent.id); count(EVENTS[3]); service.onPermission(event.agent.id, null, event.requestId); }),
    server.on('agent.created', (event,ctx) => {cardApi=ctx.paseo; outbox.observeActivity(event.agent.id); count(EVENTS[4]); service.kick(); }),
    server.on('agent.archived', (event,ctx) => {cardApi=ctx.paseo; count(EVENTS[5]); paseoAdapter.observeClosed(event.agent.id); service.onArchived(event.agent.id); controller.onArchived(event.agent.id); }),
  ];
  log(`subscribed ${removers.length} events`);

  // O08: the two maxima are printed and cleared every heartbeat period.
  const heartbeat = setInterval(() => log(`heartbeat status=${connection.status} rooms=${service.store.rooms.size} events=${JSON.stringify(received)} ${heartbeatMetricsText()}`), HEARTBEAT_MS);

  handle(healthRpc, () => ({
    contractVersion: CONTRACT_VERSION, pluginVersion: PLUGIN_VERSION, workerInstance: instance, workerPid: process.pid,
    workerStartedAt: startedAt, workerStatus: connection.status, eventSubscriptions: removers.length, eventsReceived: received, lastEventAt,
    rooms: service.store.rooms.size, roomLoadErrors: service.store.loadErrors,
    templates: { room: { ok: Boolean(service.catalog.templates.room), error: service.catalog.templateErrors.room ?? null } },
    capabilitiesError: service.catalog.capabilitiesError, snapshotsConsistent: rpc.snapshotConsistency(),
    controller: controller.health(), commandPath: controller.commandPath,
    derivedWarnings: service.store.derivedWarnings(),
  }));
  handle(sessionPreferencesRpc,input=>{try{return input.action==='read'?{ok:true,code:null,error:null,...readSessionPreferences()}:writeSessionPreferences(input.values,input.prefsVersion??-1);}catch(error){return {ok:false,code:'invalid',error:String(error),prefsVersion:null,values:null};}});
  handle(catalogRpc, () => rpc.catalog() as unknown as Record<string, unknown>);
  handle(modelsRpc, input => rpc.models(input));
  handle(listRpc, async (_input,ctx) => {cardApi=ctx.paseo;const roomEntries=await controllerRpc.entries(),hot=(roomEntries.entries??[]).some((e:{attentionCount?:number;controllerWarning?:boolean})=>Number(e.attentionCount)>0||!!e.controllerWarning);return {...rpc.list(),...roomEntries,sidebarPollMs:hot?3000:catalog.defaults.ui.sidebarPollMs} as unknown as { rooms: Record<string, unknown>[]; loadErrors: Record<string, unknown>[]; worker: string; templateErrors: Record<string, string> };});
  handle(getRpc, async (input,ctx) => {cardApi=ctx.paseo;const result=verifiedView(await rpc.get(input),instance,input);return {...result,...(input.hostCalls?{hostCalls:hostCallCounts()}:{} )};});
  handle(controllerEntriesRpc,(_input,ctx)=>{cardApi=ctx.paseo;return controllerRpc.entries();});
  handle(controllerCreateRpc, (input,ctx) => {cardApi=ctx.paseo;return controllerRpc.create(input);});
  handle(controllerOptionsRpc, (_input,ctx) => {cardApi=ctx.paseo;return controllerRpc.options();});
  handle(controllerPanelRpc, async (input,ctx) => {cardApi=ctx.paseo;const r=await controllerRpc.panel(input);return {...r,view:r.view as unknown as Record<string,unknown>|null};});
  handle(controllerActRpc, input => controllerRpc.act(input));
  handle(retryDerivedRpc,input=>controllerRpc.retryDerived(input.roomId));
  handle(controllerRequestRpc,input=>controllerRpc.requestResult(input.roomId,input.requestId,input.fingerprint));
  handle(controllerCreateResultRpc,input=>controllerRpc.createResult(input.requestId,input.fingerprint));
  handle(requestResultRpc,input=>rpc.requestResult(input.roomId,input.requestId,input.fingerprint));
  handle(controllerDetailRpc, input => controllerRpc.detail(input.roomId, input.line, input.round));
  handle(controllerArtifactRpc,input=>controllerRpc.artifact(input.roomId,input.line,input.round,input.path));
  handle(controllerPreviewRpc, input => controllerRpc.preview(input.roomId, input.input));
  handle(whoRpc,input=>controller.who(input.workdir));
  handle(lineRpc, (input,ctx) => {cardApi=ctx.paseo;return controller.command(input);});
  handle(progressRpc, async input => {
    const room = service.store.get(input.roomId);
    if (!room || !sessions(room.state).some(s => s.agentId === input.agentId || s.agentIds.includes(input.agentId))) return { items: [], error: '会话不属于这个房间' };
    try { return { items: await paseoAdapter.readProgress(input.agentId), error: null }; }
    catch (error) { return { items: [], error: error instanceof Error ? error.message : String(error) }; }
  });
  handle(createRpc, input => rpc.create(input));
  handle(actRpc, input => rpc.act(input));
  handle(reopenRpc, input => rpc.reopen(input));
  handle(archiveRpc, input => rpc.archive(input));
  handle(previewRpc, input => rpc.preview(input));
  handle(packageRpc, input => rpc.packages(input));
  handle(exportRpc, input => rpc.exportRoom(input));
  handle(draftGetRpc, input => rpc.draftGet(input));
  handle(draftPutRpc, input => rpc.draftPut(input));
  handle(draftClearRpc, input => rpc.draftClear(input));

  return async () => {
    clearInterval(projection);cardApi=null;
    clearInterval(heartbeat);
    lagProbe.stop();
    removers.forEach(remove => remove());
    await service.stop();
    await controllerEngine.stop();
    await connection.close();
    service.store.close();
    log('worker stopped');
  };
}
