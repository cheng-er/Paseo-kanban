import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
import type {ControllerRules} from './core/controller.ts';

// Bumped when an RPC contract changes shape; smoke.mjs quick compares it.
export {CONTRACT_VERSION} from './version.ts';

const requestId = z.string().min(8).max(100);
const roomId = z.string().uuid();
// Views are built on the server by shared/core/view.ts and typed there; the wire
// schema only checks the envelope so the two cannot drift apart silently.
const anyObject = z.record(z.string(), z.unknown());
export const controllerSettingsValidateRpc=defineRpc({name:'room.controller.settings.validate',input:z.object({values:anyObject,invalidateOnly:z.boolean().optional(),contractVersion:z.number().int().optional()}),output:z.object({ok:z.boolean(),error:z.string().nullable()})});
export const retryDerivedRpc=defineRpc({name:'room.derived.retry',input:z.object({roomId,contractVersion:z.number().int().optional()}),output:z.object({ok:z.boolean(),error:z.string().nullable()})});
export const sessionPreferencesRpc=defineRpc({name:'room.session.preferences',input:z.object({action:z.enum(['read','write']),prefsVersion:z.number().int().min(0).optional(),values:anyObject.optional()}).and(z.object({contractVersion:z.number().int().optional()})),output:z.object({ok:z.boolean(),prefsVersion:z.number().int().nullable(),values:anyObject.nullable(),error:z.string().nullable(),code:z.string().nullable()})});

// 0.16.0 skill: only named operations are exposed; clients cannot choose a filesystem path.
const roomSkillAction=z.enum(['read','install','remove','view']);
const roomSkillState=z.object({ok:z.boolean(),entries:z.array(z.object({id:z.string(),label:z.string(),path:z.string(),status:z.enum(['installed','current','conflict','removed','missing','skipped','failed']),message:z.string()})),content:z.string().nullable(),error:z.string().nullable()});
export type RoomSkillAction=z.infer<typeof roomSkillAction>;
export type RoomSkillState=z.infer<typeof roomSkillState>;
export const roomSkillRpc=defineRpc({name:'room.skill',input:z.object({action:roomSkillAction,contractVersion:z.number().int().optional()}),output:roomSkillState});

export const healthRpc = defineRpc({
  name: 'room.health',
  input: z.object({contractVersion:z.number().int().optional()}),
  output: z.object({
    contractVersion: z.number(),
    pluginVersion: z.string(),
    workerInstance: z.string(),
    workerPid: z.number(),
    workerStartedAt: z.string(),
    workerStatus: z.string(),
    eventSubscriptions: z.number(),
    eventsReceived: z.record(z.string(), z.number()),
    lastEventAt: z.string().nullable(),
    rooms: z.number(),
    roomLoadErrors: z.array(z.object({ roomId: z.string(), error: z.string() })),
    templates: z.record(z.string(), z.object({ ok: z.boolean(), error: z.string().nullable() })),
    capabilitiesError: z.string().nullable(),
    snapshotsConsistent: z.array(z.object({ roomId: z.string(), jsonlSeq: z.number(), snapshotSeq: z.number().nullable(), ok: z.boolean() })),
    controller: z.object({ phase: z.string(), ready: z.boolean(), text: z.string(), error: z.string().nullable() }).optional(),
    commandPath: z.string().optional(),
    derivedWarnings: z.array(z.object({roomId,part:z.string(),reason:z.string(),at:z.string()})).optional(),
  }),
});

export const catalogRpc = defineRpc({
  name: 'room.catalog',
  input: z.object({contractVersion:z.number().int().optional()}),
  output: anyObject,
});

// R201: the provider's live model list — fetched on every call, never cached or persisted.
// An unreachable provider yields an empty list plus `error`; room creation is not blocked.
export const modelsRpc = defineRpc({
  name: 'room.models',
  input: z.object({ provider: z.string().min(1).max(40) }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({
    models: z.array(z.object({
      id: z.string(), name: z.string(), note: z.string().nullable(),
      thinking: z.array(z.object({ id: z.string(), label: z.string() })),
      defaultThinking: z.string().nullable(),
    })),
    defaultModel: z.string().nullable(),
    fetchedAt: z.string(),
    error: z.string().nullable(),
  }),
});

export const listRpc = defineRpc({
  name: 'room.list',
  input: z.object({contractVersion:z.number().int().optional()}),
  output: z.object({ rooms: z.array(anyObject), loadErrors: z.array(anyObject), worker: z.string(), templateErrors: z.record(z.string(), z.string()), archiveError: z.string().nullable().default(null), entries:z.array(anyObject).optional(),workspaces:z.array(anyObject).optional(),sidebarPollMs:z.number().int().positive().optional() }),
});

export const getRpc = defineRpc({
  name: 'room.get',
  input: z.object({ roomId,knownRevision:z.string().optional(),knownWorker:z.string().optional(),hostCalls:z.boolean().optional() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ view: anyObject.nullable(), error: z.string().nullable(), worker: z.string(),unchanged:z.boolean().optional(),viewRevision:z.string().nullable().optional(),workerInstance:z.string().optional(),verifiedAt:z.number().optional(),resource:z.string().optional(),health:anyObject.nullable().optional(),hostCalls:z.record(z.string(),z.number()).optional() }),
});

/** Timeline reads stay behind the server adapter's boot-cycle guard. */
export const progressRpc = defineRpc({
  name: 'room.progress',
  input: z.object({ roomId, agentId: z.string().min(1).max(100) }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ items: z.array(anyObject), error: z.string().nullable() }),
});

const receiptTier=z.object({name:z.string(),purpose:z.string(),provider:z.string(),model:z.string(),thinking:z.string().nullable(),mode:z.string().nullable(),fast:z.boolean(),terminal:z.boolean(),approval:z.boolean(),independent:z.boolean()}).passthrough();
export const dispatchReceiptSchema=z.object({callerChecked:z.boolean().nullable().optional(),requested:z.object({tier:z.string(),model:z.string().nullable(),config:receiptTier.nullable()}),effective:receiptTier,actual:z.object({provider:z.string(),model:z.string().nullable(),thinking:z.string().nullable(),mode:z.string().nullable(),fast:z.boolean().nullable(),terminal:z.boolean(),terminalSource:z.string(),verified:z.literal('已核实'),fastStatus:z.enum(['已核实','未知']),terminalStatus:z.literal('未核对'),displayName:z.string()}).nullable(),session:z.enum(['原会话','新会话','尚未决定']),commandId:z.string().nullable(),remapChain:z.array(z.object({ruleId:z.string(),from:z.string(),to:z.string()})).optional()}).passthrough();
const sessionConfig = z.object({ provider: z.string().min(1).max(40), model: z.string().max(100).nullable(), thinking: z.string().max(60).nullable(), mode: z.string().max(60).nullable() });
export const controllerCreateRpc = defineRpc({ name: 'room.controller.create', input: z.object({ requestId, spec: z.object({ shortName: z.string().min(1).max(24), projectDir: z.string().min(1).max(500), workspaceId: z.string().min(1).max(100).optional(),rules:z.custom<ControllerRules>(v=>typeof v==='object'&&v!==null&&Array.isArray((v as ControllerRules).tiers)&&Array.isArray((v as ControllerRules).temporary)&&Array.isArray((v as ControllerRules).guidance)&&typeof (v as ControllerRules).policies==='object').optional(),firstMessage:z.string().max(4000).optional(), recordDir: z.string().max(500).optional(), controller: z.union([sessionConfig.extend({ source: z.literal('new') }), z.object({ source: z.literal('existing'), agentId: z.string().min(1).max(100),switchBypass:z.boolean().optional() })]) }) }).and(z.object({contractVersion:z.number().int().optional()})), output: z.object({ ok: z.boolean(), roomId: roomId.nullable(), recordDir: z.string().nullable(), error: z.string().nullable(), code: z.string().nullable(), duplicate: z.boolean() }) });
export const controllerOptionsRpc = defineRpc({ name: 'room.controller.options', input: z.object({contractVersion:z.number().int().optional()}), output: z.object({ workspaces: z.array(anyObject), agents: z.array(anyObject), capabilities:anyObject.nullable(),availability:anyObject,rulesDefaults:anyObject.nullable(),error: z.string().nullable() }) });
export const controllerPanelRpc=defineRpc({name:'room.controller.panel',input:z.object({agentId:z.string().min(1),workspaceId:z.string().min(1)}).and(z.object({contractVersion:z.number().int().optional()})),output:z.object({context:z.object({agentId:z.string(),workspaceId:z.string()}),binding:anyObject.nullable(),view:anyObject.nullable(),error:z.string().nullable()})});
export const controllerActRpc = defineRpc({ name: 'room.controller.act', input: z.object({ requestId, roomId, action: z.enum(['dispatch', 'rework', 'review', 'resume', 'restart', 'stop', 'done', 'abandon', 'say', 'restart-controller', 'send-now', 'bind', 'regive', 'approve', 'approve-batch', 'pending-retry', 'retry-dispatch', 'reject', 'rules', 'kill', 'notice-decision', 'archive-line', 'archive-retry', 'confirm-processes-clear', 'finish','pause','unpause','delivery-review','delivery-rework','task','question-answer']), baseSeq: z.number().int().min(0), payload: anyObject.default({}) }).and(z.object({contractVersion:z.number().int().optional()})), output: z.object({ ok: z.boolean(), seq: z.number().nullable(), error: z.string().nullable(), code: z.string().nullable(), duplicate: z.boolean(), result: anyObject.optional() }) });
export const requestResultRpc=defineRpc({name:'room.request-result',input:z.object({roomId:roomId.optional(),requestId,fingerprint:z.string().max(200000),contractVersion:z.number().int().optional()}),output:z.object({status:z.enum(['completed','in-progress','partial','missing']),reply:anyObject.nullable(),error:z.string().nullable()})});
export const controllerCreateResultRpc=defineRpc({name:'room.controller.create-result',input:z.object({requestId,fingerprint:z.string().max(200000),contractVersion:z.number().int().optional()}),output:z.object({status:z.enum(['completed','in-progress','partial','missing']),reply:anyObject.nullable(),error:z.string().nullable()})});
export const controllerRequestRpc=defineRpc({name:'room.controller.request-result',input:z.object({roomId,requestId,fingerprint:z.string().max(200000),contractVersion:z.number().int().optional()}),output:z.object({status:z.enum(['completed','in-progress','partial','missing']),reply:anyObject.nullable(),error:z.string().nullable()})});
export const controllerDetailRpc = defineRpc({ name: 'room.controller.detail', input: z.object({ roomId, line: z.string().min(1).max(100), round: z.number().int().positive().optional() }).and(z.object({contractVersion:z.number().int().optional()})), output: z.object({ ok: z.boolean(), detail: anyObject.nullable(), error: z.string().nullable() }) });
export const controllerArtifactRpc=defineRpc({name:'room.controller.artifact',input:z.object({roomId,line:z.string().min(1).max(100),round:z.number().int().positive(),path:z.string().min(1).max(4000),contractVersion:z.number().int().optional()}),output:z.object({ok:z.boolean(),file:z.object({path:z.string(),name:z.string(),size:z.number(),kind:z.enum(['text','image','other']),truncated:z.boolean(),references:z.array(z.string()),text:z.string().optional(),dataUri:z.string().optional()}).nullable(),error:z.string().nullable()})});
export const controllerPreviewRpc = defineRpc({ name: 'room.controller.preview', input: z.object({ roomId, input: z.object({ title: z.string().min(1).max(200), tier: z.string().min(1).max(60), brief: z.string().min(1).max(500), workdir: z.string().min(1).max(500), fast: z.boolean().optional(), note: z.string().max(2000).optional() }) }).and(z.object({contractVersion:z.number().int().optional()})), output: z.object({ ok: z.boolean(), sheet: anyObject.nullable(), error: z.string().nullable() }) });
export const whoRpc=defineRpc({name:'room.who',input:z.object({workdir:z.string().min(1).max(4000),contractVersion:z.number().int().optional()}),output:z.object({ok:z.literal(true),queriedAt:z.string(),realPath:z.string(),overlaps:z.array(z.object({roomId:z.string(),shortName:z.string(),kind:z.enum(['line','pending']),id:z.string(),title:z.string(),status:z.string(),controllerId:z.string().nullable(),realPath:z.string()}))})});
export const lineRpc = defineRpc({ name: 'room.line', input: z.object({ requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), roomId, command: z.enum(['plan', 'task', 'ask', 'dispatch', 'rework', 'review', 'resume', 'restart', 'stop', 'done', 'abandon', 'status']), line: z.string().max(100).nullable(), options: z.record(z.string(), z.union([z.string().max(65536), z.boolean()])).superRefine((options,ctx)=>{for(const [key,value] of Object.entries(options))if(key!=='definition'&&typeof value==='string'&&value.length>4000)ctx.addIssue({code:'custom',message:'参数过长',path:[key]});}), callerId: z.string().max(100).nullable(), queryId: z.string().max(128).optional() }).and(z.object({contractVersion:z.number().int().optional()})), output: z.object({ ok: z.boolean(), line: z.string().nullable(), agentId: z.string().nullable(), status: z.string(), commandId: z.string().optional(), error: z.string().optional(), pendingId: z.string().optional(), duplicate: z.boolean().optional(), receipt:dispatchReceiptSchema.nullable().optional(),residualCount: z.number().optional(), reason: z.string().optional(), paused: z.boolean().optional(), lines: z.array(anyObject).optional(),note:z.string().optional(),todo:z.string().optional(),task:z.string().optional(),tasks:z.array(z.string()).optional(),executionPlan:z.object({revision:z.number().int(),definition:z.object({version:z.literal(1),title:z.string().optional(),stages:z.array(z.object({id:z.string(),title:z.string(),items:z.array(z.object({id:z.string(),title:z.string()}))}))}),active:z.number().nullable(),completed:z.array(z.number()),readyHint:z.string().nullable()}).nullable().optional() }) });

const participantInput = z.object({
  provider: z.string().min(1).max(40), model: z.string().max(100).nullable(), mode: z.string().max(60).nullable(),
  thinking: z.string().max(60).nullable().optional(),
  role: z.string().max(20).nullable().optional(), label: z.string().max(40).nullable().optional(), loadUserConfig: z.boolean().optional(),
});

// 0.2: only the one room can be created; old discussion and implementation records are read only.
export const createSpec = z.object({
  template: z.literal('room'),
  shortName: z.string().min(1).max(24),
  projectDir: z.string().min(1).max(500),
  recordDir: z.string().max(500).nullable().optional(),
  participants: z.array(participantInput).min(1).max(12),
  recorder: z.object({ provider: z.string().min(1).max(40), model: z.string().max(100).nullable(), mode: z.string().max(60).nullable(), thinking: z.string().max(60).nullable().optional() }).nullable().optional(),
  guards: z.record(z.string(), z.number().positive()).optional(),
  context: z.record(z.string(), z.union([z.number().positive(), z.boolean()])).optional(),
  defaultMode: z.enum(['auto', 'none']).optional(),
});

export const createRpc = defineRpc({
  name: 'room.create',
  // R94: draftVersion binds the draft cleanup to the version this window last saw; a stale or
  // missing version leaves another window's draft untouched.
  input: z.object({ requestId, spec: createSpec, draftVersion: z.number().int().min(0).optional() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), roomId: z.string().nullable(), recordDir: z.string().nullable(), error: z.string().nullable(), code: z.string().nullable(), duplicate: z.boolean() }),
});

export const actRpc = defineRpc({
  name: 'room.act',
  input: z.object({ requestId, roomId, action: z.string().min(1).max(40), payload: anyObject.default({}), baseSeq: z.number().int().nullable().default(null), draftVersion: z.number().int().min(0).optional() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), seq: z.number().nullable(), error: z.string().nullable(), code: z.string().nullable(), duplicate: z.boolean() }),
});

export const reopenRpc = defineRpc({
  name: 'room.reopen',
  input: z.object({ requestId, roomId, note: z.string().max(2000).default('') }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), seq: z.number().nullable(), error: z.string().nullable(), code: z.string().nullable(), duplicate: z.boolean() }),
});

export const archiveRpc = defineRpc({
  name: 'room.archive',
  input: z.object({ roomId, archived: z.boolean() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), archived: z.boolean(), error: z.string().nullable() }),
});

const quoteList = z.array(z.number().int().positive()).max(50);

/** R12: what each recipient would receive now. Nothing is written. */
export const previewRpc = defineRpc({
  name: 'room.preview',
  input: z.union([
    // 0.9 (R233): `to` absent = the current target; `fill` (补齐背景 / 只问这一句) overrides `mode`; `consult` = 问问另一家.
    z.object({ kind: z.literal('ask').default('ask'), roomId, to: z.union([z.literal('all'), z.array(z.string().max(20)).max(12)]).optional(), text: z.string().max(20000), mode: z.enum(['auto', 'quote', 'none']).optional(), fill: z.enum(['fill', 'blind']).optional(), consult: z.boolean().optional(), quote_seqs: quoteList.optional(), mentions: z.array(z.string().max(20)).max(12).optional() }),
    // R119: preview a task dispatch — the executor's package (or, when a writer is chosen,
    // the writer's package plus a note that the execute package is built later).
    z.object({ kind: z.literal('task'), roomId, text: z.string().max(20000), executor: z.object({ provider: z.string().min(1).max(40), model: z.string().max(100).nullable(), mode: z.string().max(60).nullable(), thinking: z.string().max(60).nullable().optional() }), new_session: z.boolean().default(false), writer: z.string().max(20).nullable(), verifier: z.string().max(20).nullable(), quote_seqs: quoteList.optional() }),
  ]).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), error: z.string().nullable(), packages: z.array(anyObject) }),
});

/** R12: the packages a batch actually sent, with their manifests, read from the record. */
export const packageRpc = defineRpc({
  name: 'room.packages',
  input: z.object({ roomId, batchId: z.string().max(40) }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), error: z.string().nullable(), packages: z.array(anyObject) }),
});

export const exportRpc = defineRpc({
  name: 'room.export',
  input: z.object({ roomId }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), recordDir: z.string().nullable(), roomMd: z.string().nullable(), error: z.string().nullable() }),
});

const draftName = z.string().min(1).max(80);

/** R49: host drafts live under `{data}/drafts/`, never in the room record. */
export const draftGetRpc = defineRpc({
  name: 'room.draft.get',
  input: z.object({ name: draftName }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), data: anyObject.nullable(), version: z.number().int().min(0), error: z.string().nullable() }),
});

// R84/R85: put/clear carry the version the writer last saw. A checked draft (new-room or a
// room id) refuses a stale write instead of silently overwriting; `screen` never checks.
export const draftPutRpc = defineRpc({
  name: 'room.draft.put',
  input: z.object({ name: draftName, data: anyObject, baseVersion: z.number().int().min(0).optional() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), conflict: z.boolean(), version: z.number().int().min(0), data: anyObject.nullable(), error: z.string().nullable() }),
});

export const draftClearRpc = defineRpc({
  name: 'room.draft.clear',
  input: z.object({ name: draftName, form: z.string().max(40).nullable().optional(), baseVersion: z.number().int().min(0).optional() }).and(z.object({contractVersion:z.number().int().optional()})),
  output: z.object({ ok: z.boolean(), conflict: z.boolean(), version: z.number().int().min(0), data: anyObject.nullable(), error: z.string().nullable() }),
});

export const controllerEntriesRpc=defineRpc({name:"room.controller.entries",input:z.object({contractVersion:z.number().int().optional()}),output:z.object({entries:z.array(anyObject),workspaces:z.array(anyObject)})});
