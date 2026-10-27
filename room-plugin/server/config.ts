// Plugin data (templates, roles, capability table, defaults) is read from the
// deployed plugin directory; user overrides from ~/.paseo/discussion-room/config.json.
// Paseo's own config.json is only read (daemon.listen and this plugin's path).
import fs from 'node:fs';
import path from 'node:path';
import { loadCapabilities, loadSheetSections, loadTemplate, type CapabilityTable, type TemplateDef } from '../shared/core/templates.ts';
import { placeholders, ROLE_PLACEHOLDERS } from '../shared/core/pack.ts';
import type { ContextSettings, GuardSettings, TemplateId } from '../shared/core/record.ts';
import { dateStamp, expandDirTemplate } from '../shared/core/paths.ts';
import type { ProjectDocsSettings } from '../shared/core/projectdocs.ts';
import { paseoHome, readPaseoConfig } from './adapter/connection.ts';

export interface Defaults {
  timezone: string;
  guards: {
    discussion_turn_minutes: number; sheet_turn_minutes: number; implement_turn_minutes: number; verify_turn_minutes: number;
    ask_limit: number; rework_limit: number; token_budget: number; context_swap_tokens?: number;
  };
  /** room-1 (§10): character budgets of the delivery algorithm. */
  context: ContextSettings;
  recordDirTemplate: string;
  conclusionExportDirTemplate: string;
  rebuildMaxChars: number;
  worker: { tickMs: number; waitSliceMs: number; lockPollMs: number };
  ui: { roomPollMs: number; listPollMs: number; sidebarPollMs: number; displayChars: number };
  /**
   * 0.10 (R405): how the project's instruction files reach the executor and the verifier — `paths`
   * (they read the files) or `inline` (the texts go into the package, `inlineChars` in total). Absent
   * in an older user config: paths, 8000.
   */
  projectDocs?: ProjectDocsSettings;
  /** Test switches. `recorderFault` makes every recorder reply fail one mechanical check (R18). */
  debug: { rpcDelayMs: number; injectSendError: Record<string, string> | null; pauseAfterSendMs?: number; recorderFault?: 'missing_block' | 'missing_section' | 'bad_citation' | 'tools_used' | null; conclusionExportFault?: 'unwritable' | null };
}

export interface Catalog {
  pluginDir: string;
  dataDir: string;
  defaults: Defaults;
  capabilities: CapabilityTable | null;
  capabilitiesError: string | null;
  templates: Partial<Record<TemplateId, TemplateDef>>;
  /** Keyed by template id; `sheet` when templates/sheet.md cannot be used (the relay refuses to start). */
  templateErrors: Partial<Record<TemplateId | 'sheet', string>>;
  roles: Record<string, string>;
  sheetSections: string[];
  loadedAt: string;
}

export function dataHome(): string {
  return path.join(paseoHome(), 'discussion-room');
}

function deepMerge<T>(base: T, override: unknown): T {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
    const current = out[k];
    out[k] = current && typeof current === 'object' && !Array.isArray(current) && v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(current, v) : v;
  }
  return out as T;
}

export function resolvePluginDir(): string {
  const configured = readPaseoConfig().pluginPath;
  if (configured && fs.existsSync(path.join(configured, 'paseo-plugin.json'))) return configured;
  // Tests run the server modules straight from the repository.
  const fromEnv = process.env.DISCUSSION_ROOM_PLUGIN_DIR;
  if (fromEnv) return fromEnv;
  throw new Error('找不到 discussion-room 插件目录（config.json 的 plugins.discussion-room.path）');
}

export function loadCatalog(pluginDir = resolvePluginDir()): Catalog {
  const read = (rel: string) => fs.readFileSync(path.join(pluginDir, rel), 'utf8');
  const base = JSON.parse(read('data/defaults.json')) as Defaults;
  const userFile = path.join(dataHome(), 'config.json');
  let defaults = base;
  if (fs.existsSync(userFile)) {
    try { defaults = deepMerge(base, JSON.parse(fs.readFileSync(userFile, 'utf8'))); }
    catch (error) { throw new Error(`用户配置 ${userFile} 无法读取：${error instanceof Error ? error.message : String(error)}`); }
  }
  const roles: Record<string, string> = {};
  const rolesDir = path.join(pluginDir, 'templates', 'roles');
  for (const file of fs.existsSync(rolesDir) ? fs.readdirSync(rolesDir) : []) {
    // O10: a CRLF checkout must not leak \r into the role prompt or the two length counts.
    if (file.endsWith('.md')) roles[file.slice(0, -3)] = fs.readFileSync(path.join(rolesDir, file), 'utf8').replace(/\r\n/g, '\n');
  }
  const cap = loadCapabilities(read('data/capabilities.json'));
  const templates: Catalog['templates'] = {};
  const templateErrors: Catalog['templateErrors'] = {};
  for (const id of ['room'] as TemplateId[]) {
    let source: string;
    try { source = read(`templates/${id}.md`); } catch { templateErrors[id] = `缺少 templates/${id}.md`; continue; }
    const loaded = loadTemplate(id, source, Object.keys(roles));
    if (!loaded.ok) { templateErrors[id] = loaded.error; continue; }
    // A role prompt may only use the placeholders its role is given.
    const bad = loaded.template.stages.map(s => s.prompt).filter((p): p is string => Boolean(p))
      .flatMap(p => placeholders(roles[p]).filter(k => !(ROLE_PLACEHOLDERS[p] ?? []).includes(k)).map(k => `${p}.md 的 {{${k}}}`));
    if (bad.length) { templateErrors[id] = `角色提示词里有未知占位符：${bad.join('、')}`; continue; }
    templates[id] = loaded.template;
  }
  let sheetSections: string[] = [];
  try { sheetSections = loadSheetSections(read('templates/sheet.md')); } catch { templateErrors.sheet = '缺少 templates/sheet.md'; }
  if (!sheetSections.length && !templateErrors.sheet) templateErrors.sheet = 'templates/sheet.md 没有列出任何必填节';
  return {
    pluginDir, dataDir: path.join(pluginDir, 'data'), defaults,
    capabilities: cap.ok ? cap.table : null, capabilitiesError: cap.ok ? null : cap.error,
    templates, templateErrors, roles, sheetSections, loadedAt: new Date().toISOString(),
  };
}

export function guardSettings(defaults: Defaults, override?: Partial<Record<keyof Defaults['guards'], number>>): GuardSettings {
  const g = { ...defaults.guards, ...(override ?? {}) };
  const min = (m: number) => Math.round(m * 60_000);
  return {
    discussion_turn_ms: min(g.discussion_turn_minutes), sheet_turn_ms: min(g.sheet_turn_minutes), implement_turn_ms: min(g.implement_turn_minutes),
    verify_turn_ms: min(g.verify_turn_minutes), ask_limit: g.ask_limit, rework_limit: g.rework_limit, token_budget: g.token_budget,
    ...(typeof g.context_swap_tokens === 'number' ? { context_swap_tokens: g.context_swap_tokens } : {}),
  };
}

export function recordDirFor(template: string, projectDir: string, shortName: string, now = new Date(), data = dataHome(), timeZone?: string): string {
  return expandDirTemplate(template, { data, project: projectDir.replace(/[\\/]+$/, ''), date: dateStamp(now, timeZone), short: shortName });
}

export function conclusionExportDirFor(template: string, projectDir: string, shortName: string, createdAt: Date, timeZone?: string): string {
  return expandDirTemplate(template, { project: projectDir.replace(/[\\/]+$/, ''), date: dateStamp(createdAt, timeZone), short: shortName });
}
