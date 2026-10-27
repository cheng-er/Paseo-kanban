// Template and capability-table loading. Inputs are file contents; the server reads
// the files, this module decides whether they are usable. A configuration error
// refuses the template (with a reason for the room list); only a display body that
// cannot be read falls back to raw text.
import { parseYaml, splitFrontMatter, YamlError, type YamlValue } from './yaml.ts';
import type { ResumeCapability, TemplateId, WriteCapability } from './record.ts';

export type StageAction = 'host_input' | 'converse' | 'gate' | 'finish' | 'document';
export type StopType = 'none' | 'host' | 'gate' | 'end';
export type GuardKey = 'discussion_turn_ms' | 'sheet_turn_ms' | 'implement_turn_ms' | 'verify_turn_ms';

export interface StageDef {
  id: string;
  name: string;
  action: StageAction;
  stop: StopType;
  optional: boolean;
  prompt: string | null;
  role: string | null;
  block: string | null;
  artifact: string | null;
  gate: string | null;
  timeout: GuardKey | null;
  lock: boolean;
}

export interface TemplateDef {
  id: TemplateId;
  version: number;
  name: string;
  promptVersion: number;
  minParticipants: number;
  maxParticipants: number;
  roles: string[];
  stages: StageDef[];
  body: string;
  bodyRaw: boolean;
}

export interface TemplateLoad { ok: true; template: TemplateDef }
export interface TemplateFailure { ok: false; id: string; error: string }

const ACTIONS: readonly StageAction[] = ['host_input', 'converse', 'gate', 'finish', 'document'];
const STOPS: readonly StopType[] = ['none', 'host', 'gate', 'end'];
const GUARD_KEYS: readonly GuardKey[] = ['discussion_turn_ms', 'sheet_turn_ms', 'implement_turn_ms', 'verify_turn_ms'];

// The engine runs these action sequences; a template may rename stages and change
// prompts, blocks, artifacts and timeouts, but not invent a new sequence.
// Implementation is no longer a template of its own: it runs as a relay inside the room (R3, relay.ts).
const SEQUENCES: Partial<Record<TemplateId, { actions: StageAction[]; optional: StageAction[] }>> = {
  room: { actions: ['host_input', 'converse', 'finish'], optional: [] },
};

function str(map: Record<string, YamlValue>, key: string, required: boolean, where: string): string | null {
  const value = map[key];
  if (value === undefined || value === null) { if (required) throw new Error(`${where}缺少「${key}」`); return null; }
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${where}「${key}」应为文字`);
  return String(value);
}

function asMap(value: YamlValue | undefined, where: string): Record<string, YamlValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where}应为映射`);
  return value;
}

export function loadTemplate(id: string, source: string, availablePrompts: readonly string[]): TemplateLoad | TemplateFailure {
  try {
    const parts = splitFrontMatter(source);
    if (!parts) throw new Error('文件开头没有 --- 包住的 YAML 头');
    const head = asMap(parseYaml(parts.head, parts.headStartLine), 'YAML 头');
    const templateId = str(head, 'id', true, '模板')!;
    if (templateId !== id) throw new Error(`模板 id「${templateId}」与文件名「${id}」不一致`);
    if (!(templateId in SEQUENCES)) throw new Error(`未知模板「${templateId}」，引擎只支持 ${Object.keys(SEQUENCES).join('、')}`);
    const version = Number(head.version);
    const promptVersion = Number(head.prompt_version ?? 1);
    if (!Number.isInteger(version) || version < 1) throw new Error('version 应为正整数');
    if (!Number.isInteger(promptVersion) || promptVersion < 1) throw new Error('prompt_version 应为正整数');
    const participants = head.participants === undefined ? {} : asMap(head.participants, 'participants');
    const min = Number(participants.min ?? (templateId === 'room' ? 2 : 3));
    const max = Number(participants.max ?? (templateId === 'room' ? 6 : 3));
    if (!(min >= 1 && max >= min && max <= 12)) throw new Error('participants 的 min/max 不合理');
    const roles = Array.isArray(head.roles) ? head.roles.map(String) : [];
    if (!Array.isArray(head.stages) || head.stages.length === 0) throw new Error('stages 应为非空列表');

    const seen = new Set<string>();
    const stages: StageDef[] = head.stages.map((raw, index) => {
      const where = `第 ${index + 1} 个阶段`;
      const m = asMap(raw, where);
      const stageId = str(m, 'id', true, where)!;
      if (!/^[a-z][a-z0-9_-]*$/.test(stageId)) throw new Error(`${where} id「${stageId}」只能用小写字母、数字、下划线、短横线`);
      if (seen.has(stageId)) throw new Error(`阶段 id「${stageId}」重复`);
      seen.add(stageId);
      const action = str(m, 'action', true, where) as StageAction;
      if (!ACTIONS.includes(action)) throw new Error(`${where}（${stageId}）动作「${action}」未知，可用：${ACTIONS.join('、')}`);
      const stop = (str(m, 'stop', true, where) ?? 'none') as StopType;
      if (!STOPS.includes(stop)) throw new Error(`${where}（${stageId}）停止类型「${stop}」未知，可用：${STOPS.join('、')}`);
      const gate = str(m, 'gate', false, where);
      if (stop === 'gate' && !gate) throw new Error(`${where}（${stageId}）停止类型是 gate，但缺少 gate 名称`);
      if (action === 'gate' && stop !== 'gate') throw new Error(`${where}（${stageId}）是闸门动作，停止类型必须是 gate`);
      const prompt = str(m, 'prompt', false, where);
      if (prompt && !availablePrompts.includes(prompt)) throw new Error(`${where}（${stageId}）引用的角色提示词「${prompt}」不存在于 templates/roles`);
      if (['converse', 'document'].includes(action) && !prompt) throw new Error(`${where}（${stageId}）缺少 prompt`);
      const role = str(m, 'role', false, where);
      if (action === 'document') {
        if (!role) throw new Error(`${where}（${stageId}）缺少 role`);
        if (!roles.includes(role)) throw new Error(`${where}（${stageId}）的 role「${role}」不在 roles 列表里`);
        if (!str(m, 'block', false, where)) throw new Error(`${where}（${stageId}）缺少 block（回复里的文档标记名）`);
        if (!str(m, 'artifact', false, where)) throw new Error(`${where}（${stageId}）缺少 artifact（落盘文件名模式）`);
      }
      const timeout = str(m, 'timeout', false, where) as GuardKey | null;
      if (timeout && !GUARD_KEYS.includes(timeout)) throw new Error(`${where}（${stageId}）timeout「${timeout}」未知，可用：${GUARD_KEYS.join('、')}`);
      return {
        id: stageId, name: str(m, 'name', true, where)!, action, stop, optional: m.optional === true, prompt, role,
        block: str(m, 'block', false, where), artifact: str(m, 'artifact', false, where), gate, timeout, lock: m.lock === true,
      };
    });

    const expected = SEQUENCES[templateId as TemplateId]!;
    const actions = stages.map(s => s.action);
    if (actions.join(',') !== expected.actions.join(',')) {
      throw new Error(`阶段动作顺序应为 ${expected.actions.join(' → ')}，实际是 ${actions.join(' → ')}`);
    }
    stages.forEach(s => {
      if (s.optional && !expected.optional.includes(s.action)) throw new Error(`阶段「${s.id}」不能设为可选`);
    });
    const body = parts.body.trim();
    return { ok: true, template: { id: templateId as TemplateId, version, name: str(head, 'name', true, '模板')!, promptVersion, minParticipants: min, maxParticipants: max, roles, stages, body, bodyRaw: !body } };
  } catch (error) {
    const message = error instanceof YamlError || error instanceof Error ? error.message : String(error);
    return { ok: false, id, error: message };
  }
}

export interface CapabilityEntry {
  provider: string;
  mode: string | null;
  label: string;
  write: WriteCapability;
  resume: ResumeCapability;
  defaultFor: string[];
  env: Record<string, string>;
  note: string | null;
  /** One sentence about this entry as the recorder, shown only where the recorder is chosen. */
  recorderNote: string | null;
}

export interface CapabilityTable {
  version: number;
  /**
   * `acp`: reached through Paseo's ACP adapters. 0.9 (R239) `systemPrompt`: Paseo passes a session's
   * systemPrompt to this provider (S12: Claude appends it to Claude Code's prompt, Codex sends it as
   * developer instructions; ACP adapters ignore it) — the talker rules go there instead of the package.
   */
  /**
   * 0.10 (R405) `loadsProjectFiles`: project instruction files the provider's CLI reads by itself (paths
   * relative to the project, `*` within one folder) — unless the session runs with that provider's
   * skip-user-instructions switch, under which Claude reads none of them.
   * 0.10 (R403) `freshVerifier`: this provider can be a dispatch's own verifier session, in `mode`;
   * `asksToRun` says its commands wait for the host's approval (the composer says so).
   */
  providers: Record<string, { label: string; aliases: string[]; acp?: boolean; systemPrompt?: boolean; loadsProjectFiles?: string[]; freshVerifier?: { mode: string; asksToRun: boolean } }>;
  userConfig: Record<string, { env: Record<string, string>; defaultSkip: boolean; canSkip: boolean; notice: string; note?: string; nativeResumeKeepsEnv?: boolean }>;
  entries: CapabilityEntry[];
}

const WRITES: readonly WriteCapability[] = ['readonly', 'ask', 'direct', 'unknown'];
const RESUMES: readonly ResumeCapability[] = ['native', 'rebuild', 'unknown'];
const DEFAULT_FOR = ['discussion', 'recorder', 'designer', 'executor', 'verifier'];

export function loadCapabilities(source: string): { ok: true; table: CapabilityTable } | { ok: false; error: string } {
  try {
    const raw = JSON.parse(source) as Record<string, unknown>;
    if (raw.version !== 1) throw new Error('version 应为 1');
    const providers = (raw.providers ?? {}) as CapabilityTable['providers'];
    if (typeof providers !== 'object' || Array.isArray(providers)) throw new Error('providers 应为对象');
    for (const [id, p] of Object.entries(providers)) {
      if (!p || typeof p.label !== 'string') throw new Error(`providers.${id}.label 缺失`);
      if (!Array.isArray(p.aliases)) p.aliases = [];
      if (p.acp !== undefined && typeof p.acp !== 'boolean') throw new Error(`providers.${id}.acp 应为布尔值`);
      if (p.systemPrompt !== undefined && typeof p.systemPrompt !== 'boolean') throw new Error(`providers.${id}.systemPrompt 应为布尔值`);
      if (p.loadsProjectFiles !== undefined && !(Array.isArray(p.loadsProjectFiles) && p.loadsProjectFiles.every(x => typeof x === 'string' && x.trim()))) throw new Error(`providers.${id}.loadsProjectFiles 应为文件名数组`);
      if (p.freshVerifier !== undefined && !(p.freshVerifier && typeof p.freshVerifier.mode === 'string' && p.freshVerifier.mode && typeof p.freshVerifier.asksToRun === 'boolean')) throw new Error(`providers.${id}.freshVerifier 应为 { mode, asksToRun }`);
      if (p.freshVerifier && p.acp === true) throw new Error(`providers.${id} 是 ACP 接入，不能作新开的验收方`);
    }
    const userConfig = (raw.userConfig ?? {}) as CapabilityTable['userConfig'];
    for (const [id, u] of Object.entries(userConfig)) {
      if (!u || typeof u.env !== 'object' || typeof u.notice !== 'string') throw new Error(`userConfig.${id} 需要 env 与 notice`);
      u.defaultSkip = u.defaultSkip === true;
      if (typeof u.canSkip !== 'boolean') throw new Error(`userConfig.${id}.canSkip 应为布尔值`);
      if (u.note !== undefined && typeof u.note !== 'string') throw new Error(`userConfig.${id}.note 应为文字`);
      if (u.nativeResumeKeepsEnv !== undefined && typeof u.nativeResumeKeepsEnv !== 'boolean') throw new Error(`userConfig.${id}.nativeResumeKeepsEnv 应为布尔值`);
    }
    if (!Array.isArray(raw.entries)) throw new Error('entries 应为数组');
    const keys = new Set<string>();
    const entries = raw.entries.map((e: Record<string, unknown>, i: number) => {
      const where = `entries[${i}]`;
      if (typeof e.provider !== 'string' || !e.provider) throw new Error(`${where}.provider 缺失`);
      const mode = e.mode === null || e.mode === undefined ? null : String(e.mode);
      const key = `${e.provider}/${mode ?? ''}`;
      if (keys.has(key)) throw new Error(`${where} 与前面的条目重复：${key}`);
      keys.add(key);
      if (!WRITES.includes(e.write as WriteCapability)) throw new Error(`${where}.write 应为 ${WRITES.join('/')}`);
      if (!RESUMES.includes(e.resume as ResumeCapability)) throw new Error(`${where}.resume 应为 ${RESUMES.join('/')}`);
      const defaultFor = Array.isArray(e.defaultFor) ? e.defaultFor.map(String) : [];
      defaultFor.forEach(d => { if (!DEFAULT_FOR.includes(d)) throw new Error(`${where}.defaultFor 含未知用途「${d}」`); });
      const env = (e.env ?? {}) as Record<string, string>;
      return { provider: e.provider, mode, label: typeof e.label === 'string' ? e.label : key, write: e.write as WriteCapability, resume: e.resume as ResumeCapability, defaultFor, env, note: typeof e.note === 'string' ? e.note : null, recorderNote: typeof e.recorderNote === 'string' ? e.recorderNote : null };
    });
    for (const d of ['designer', 'executor', 'verifier', 'recorder']) {
      if (entries.filter(e => e.defaultFor.includes(d)).length > 1) throw new Error(`defaultFor「${d}」只能有一个条目`);
    }
    for (const [id, p] of Object.entries(providers)) {
      if (p.freshVerifier && !entries.some(e => e.provider === id && e.mode === p.freshVerifier!.mode)) throw new Error(`providers.${id}.freshVerifier.mode「${p.freshVerifier.mode}」不在 entries 里`);
    }
    return { ok: true, table: { version: 1, providers, userConfig, entries } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Unknown combinations are labelled, never blocked. */
export function capabilityFor(table: CapabilityTable, provider: string, mode: string | null): CapabilityEntry {
  const found = table.entries.find(e => e.provider === provider && e.mode === (mode || null));
  return found ?? { provider, mode, label: `${provider}${mode ? ` · ${mode}` : ''}`, write: 'unknown', resume: 'unknown', defaultFor: [], env: {}, note: null, recorderNote: null };
}

/**
 * 0.8 (R205): the new-room form pre-selects discussion defaults, but never an ACP provider —
 * those entries stay selectable by hand only.
 */
export function defaultParticipantEntries(table: CapabilityTable): CapabilityEntry[] {
  return table.entries.filter(e => e.defaultFor.includes('discussion') && table.providers[e.provider]?.acp !== true);
}

export const WRITE_LABEL: Record<WriteCapability, string> = { readonly: '只读', ask: '写前请求', direct: '可直接写工作区', unknown: '未验证' };
export const RESUME_LABEL: Record<ResumeCapability, string> = { native: '续接', rebuild: '重启后重建', unknown: '续接未验证' };

/** Required sections of a task sheet: every `- ` item under the first `## ` heading in templates/sheet.md. */
export function loadSheetSections(source: string): string[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(l => /^##\s/.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const m = line.match(/^-\s+(.+?)\s*$/);
    if (m) out.push(m[1].replace(/[（(].*$/, '').trim());
  }
  return out;
}

/**
 * §10 (after the S1 ruling): the entry marked `defaultFor: recorder`; without one, the first provider in
 * table order that no participant uses (its first entry), or the first participant's provider. A recorder
 * may share a provider with a participant. Shared by the server and the new-room form.
 */
export function defaultRecorderEntry(table: CapabilityTable, participants: readonly { provider: string }[]): { provider: string; mode: string | null } {
  const flagged = table.entries.find(e => e.defaultFor.includes('recorder'));
  if (flagged) return { provider: flagged.provider, mode: flagged.mode };
  const taken = new Set(participants.map(p => p.provider));
  const provider = Object.keys(table.providers).find(id => !taken.has(id)) ?? participants[0]?.provider ?? Object.keys(table.providers)[0];
  return { provider, mode: table.entries.find(e => e.provider === provider)?.mode ?? null };
}
