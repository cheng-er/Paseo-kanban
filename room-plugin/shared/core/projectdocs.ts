// 0.10 (R405): the project's own instruction files, handed to the executor and the verifier. The
// server finds them (fs); what one session is given, and how, is decided here.
import type { CapabilityTable } from './templates.ts';

/** Root files looked for, in this order; then every `.claude\rules\*.md`. Listed only when they exist. */
export const PROJECT_DOC_FILES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'] as const;

/** How the files reach the session: their paths (default) or their text (the fallback R405 allows). */
export interface ProjectDocsSettings { mode: 'paths' | 'inline'; inlineChars: number }
export const PROJECT_DOCS_DEFAULTS: ProjectDocsSettings = { mode: 'paths', inlineChars: 8000 };

/** The files one session is to be given, with their text when the mode is inline. */
export interface ProjectDocs extends ProjectDocsSettings {
  /** Project-relative paths, Windows separators. */
  files: string[];
  contents?: Record<string, string>;
}

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** `.claude/rules/*.md` style: `*` stands for any name inside one folder. */
export function docMatches(pattern: string, file: string): boolean {
  const re = new RegExp(`^${norm(pattern).split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
  return re.test(norm(file));
}

/**
 * The files a session must be pointed at: the ones found, minus those its provider reads by itself
 * (`loadsProjectFiles`). A session running with its provider's skip-user-instructions switch reads
 * none (Claude: the switch turns off project CLAUDE.md too), so it gets them all.
 */
export function projectDocsFor(caps: CapabilityTable, session: { provider: string; env: Record<string, string> }, found: readonly string[]): string[] {
  const switchKeys = Object.keys(caps.userConfig[session.provider]?.env ?? {});
  const skips = switchKeys.length > 0 && switchKeys.every(k => k in session.env);
  const native = skips ? [] : caps.providers[session.provider]?.loadsProjectFiles ?? [];
  return found.filter(f => !native.some(pattern => docMatches(pattern, f)));
}

/** Same set of files, whatever the order or case. */
export function sameDocs(a: readonly string[] | null | undefined, b: readonly string[]): boolean {
  if (!a) return false;
  const x = [...a].map(norm).sort();
  const y = [...b].map(norm).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * The 【项目说明】 part: the paths to read before starting, or (inline) the texts up to `inlineChars`
 * in total — a file that would pass the limit is named with a note instead. Null when there is none.
 */
export function projectDocsPart(docs: ProjectDocs | null | undefined): string | null {
  if (!docs?.files.length) return null;
  if (docs.mode !== 'inline') return `【项目说明】开工前先读这些文件：${docs.files.join('、')}`;
  const lines = ['【项目说明】这个项目的说明文件如下，开工前先读：'];
  let used = 0;
  for (const f of docs.files) {
    const text = (docs.contents?.[f] ?? '').trim();
    if (docs.contents?.[f] === undefined) { lines.push(`—— ${f}（没能读取，请自己打开这个文件）——`); continue; }
    if (used + text.length > docs.inlineChars) { lines.push(`—— ${f}（全文 ${text.length} 字，附上会超过 ${docs.inlineChars} 字的上限，请自己读这个文件）——`); continue; }
    used += text.length;
    lines.push(`—— ${f} ——`, text);
  }
  return lines.join('\n');
}
