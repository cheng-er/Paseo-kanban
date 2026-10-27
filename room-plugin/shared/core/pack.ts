// Message packages: the exact text a participant receives. Written to JSONL before
// sending and never rebuilt for a retry, so a retry sends the same bytes.

/** Replaces `{{name}}` placeholders; unknown placeholders are left visible so a broken template shows up in the package. */
export function renderPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key: string) => (key in values ? values[key] : whole)).replace(/\n{3,}/g, '\n\n').trim();
}

export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map(m => m[1]))];
}

export const ROLE_PLACEHOLDERS: Record<string, readonly string[]> = {
  talker: [],
  recorder: [],
  'task-writer': [],
  'task-executor': [],
  'task-verifier': [],
};
