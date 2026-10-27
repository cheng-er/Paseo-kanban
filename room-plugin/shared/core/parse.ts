// Lenient reading of participant replies: document blocks and required sections of the
// implementation documents (kept for the relay of checkpoint two). Parsing never stops a room.

function sections(text: string, level: number): { title: string; body: string }[] {
  const marker = '#'.repeat(level);
  const re = new RegExp(`^${marker}\\s+(.+?)\\s*#*\\s*$`, 'gm');
  const hits: { title: string; index: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) hits.push({ title: m[1].trim(), index: m.index, end: re.lastIndex });
  return hits.map((h, i) => ({ title: h.title, body: text.slice(h.end, i + 1 < hits.length ? hits[i + 1].index : text.length).trim() }));
}

/**
 * Extracts `<<<名>>> … <<<名结束>>>`. Returns null when the start or end marker is
 * missing. When a reply quotes the markers more than once, the last complete block wins.
 */
export function extractBlock(text: string, name: string): string | null {
  const start = `<<<${name}>>>`;
  const end = `<<<${name}结束>>>`;
  const endAt = text.lastIndexOf(end);
  if (endAt < 0) return null;
  const startAt = text.lastIndexOf(start, endAt);
  if (startAt < 0) return null;
  return text.slice(startAt + start.length, endAt).replace(/^\s*\n/, '').replace(/\s+$/, '') + '\n';
}

export function missingSections(sheet: string, required: readonly string[]): string[] {
  const titles = sections(sheet, 2).map(s => s.title.replace(/[：:]$/, '').trim());
  return required.filter(r => !titles.some(t => t === r || t.startsWith(r)));
}

/** `指令单版本：v3` (old records: `任务单版本：v3`) in the delivery note; null when not declared. */
export function declaredSheetVersion(delivery: string): number | null {
  const m = delivery.match(/(?:指令单|任务单)版本\s*[：:]\s*v?(\d+)/i);
  return m ? Number(m[1]) : null;
}
