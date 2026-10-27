// 0.10 (R405): find the project's instruction files — root CLAUDE.md, CLAUDE.local.md, AGENTS.md and
// every .claude\rules\*.md — as they are named on disk. Only files that exist are listed.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DOC_FILES } from '../shared/core/projectdocs.ts';

function entries(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

/** Project-relative paths (Windows separators), root files first in the fixed order, then the rules by name. */
export function findProjectDocs(projectDir: string): string[] {
  const root = entries(projectDir).filter(e => e.isFile());
  const out: string[] = [];
  for (const name of PROJECT_DOC_FILES) {
    const hit = root.find(e => e.name.toLowerCase() === name.toLowerCase());
    if (hit) out.push(hit.name);
  }
  const claude = entries(projectDir).find(e => e.isDirectory() && e.name.toLowerCase() === '.claude');
  const rules = claude ? entries(path.join(projectDir, claude.name)).find(e => e.isDirectory() && e.name.toLowerCase() === 'rules') : undefined;
  if (claude && rules) {
    const files = entries(path.join(projectDir, claude.name, rules.name)).filter(e => e.isFile() && e.name.toLowerCase().endsWith('.md')).map(e => e.name).sort();
    for (const f of files) out.push(`${claude.name}\\${rules.name}\\${f}`);
  }
  return out;
}

/** The texts of the given files; an unreadable one is left out (the package then names it instead). */
export function readProjectDocs(projectDir: string, files: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) {
    try { out[f] = fs.readFileSync(path.join(projectDir, f), 'utf8'); } catch { /* named in the package instead */ }
  }
  return out;
}
