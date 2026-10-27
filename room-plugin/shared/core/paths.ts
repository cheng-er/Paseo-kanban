// Directory templates and path comparisons for the one room (R50, R51, R53).
// String operations only: no filesystem, no Node built-ins.

function localDateStamp(now: Date): string {
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
}

export function validTimeZone(timeZone: string): boolean {
  try { new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(0)); return true; }
  catch { return false; }
}

export function dateStamp(now = new Date(), timeZone?: string): string {
  if (!timeZone) return localDateStamp(now);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const value = (kind: Intl.DateTimeFormatPartTypes) => parts.find(x => x.type === kind)?.value ?? '';
    const [year, month, day] = [value('year'), value('month'), value('day')];
    return year && month && day ? `${year}${month}${day}` : localDateStamp(now);
  } catch { return localDateStamp(now); }
}

/**
 * 0.10 r1 (U2): a time as the room says it, in its time zone and naming that zone —
 * 「2026 年 9 月 27 日 22:19（Asia/Shanghai，GMT+8）」. An invalid zone falls back to local time, named.
 */
export function zonedStamp(now = new Date(), timeZone?: string): string {
  const zone = timeZone && validTimeZone(timeZone) ? timeZone : undefined;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset' }).formatToParts(now);
  const value = (kind: Intl.DateTimeFormatPartTypes) => parts.find(x => x.type === kind)?.value ?? '';
  const name = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `${value('year')} 年 ${value('month')} 月 ${value('day')} 日 ${value('hour')}:${value('minute')}（${name}，${value('timeZoneName')}）`;
}

/** Collapse `/` and `\` and drop a trailing separator; comparison is case-insensitive. */
export function normalizeDir(dir: string): string {
  return dir.replace(/\//g, '\\').replace(/\\+$/, '');
}

/**
 * True when `target` is `root` or a path under it. `D:\work\a` is not inside `D:\work\ab`.
 * Empty root never contains anything.
 */
export function pathInside(root: string, target: string): boolean {
  const r = normalizeDir(root).toLowerCase();
  const t = normalizeDir(target).toLowerCase();
  if (!r || !t) return false;
  return t === r || t.startsWith(`${r}\\`);
}

export function expandDirTemplate(template: string, vars: { data?: string; project?: string; date: string; short: string }): string {
  return template
    .replaceAll('{data}', vars.data ?? '')
    .replaceAll('{project}', (vars.project ?? '').replace(/[\\/]+$/, ''))
    .replaceAll('{date}', vars.date)
    .replaceAll('{short}', vars.short);
}

/**
 * The project-relative prefix of an export template: after `{project}` and before the first
 * remaining placeholder. Default template → `输出\讨论室`.
 */
export function templateRootAfterProject(template: string): string {
  const marker = '{project}';
  const i = template.indexOf(marker);
  if (i < 0) return '';
  let rest = template.slice(i + marker.length).replace(/^[\\/]+/, '');
  const next = rest.search(/\{[a-z]+\}/i);
  if (next >= 0) rest = rest.slice(0, next);
  return rest.replace(/[\\/]+$/, '');
}

/** If `base` is taken, try `base-2`, `base-3`, … */
export function uniqueDir(base: string, taken: (dir: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  throw new Error(`无法为 ${base} 分配不冲突的目录`);
}

/** Empty field → expand the template; a path with `{…}` is a template; otherwise the filled path as-is. */
export function previewRecordDir(filled: string, template: string, vars: { data?: string; project?: string; date: string; short: string }): string {
  const src = filled.trim() || template;
  return src.includes('{') ? expandDirTemplate(src, vars) : src;
}
