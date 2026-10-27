/**
 * 0.13.2 C03: the fourth mechanical check only compares `git status --porcelain` digests.
 * It does not prove file contents are unchanged, so it is named for what it measures.
 * Ledgers keep whatever name they were written with; old names are mapped for display only.
 */
export const MAIN_GIT_CHECK = '主工作区 Git 状态未变';
/** m4 (0.13.2): shown once in the passed detail, after 「Git 状态摘要相同」. */
export const MAIN_GIT_CHECK_NOTE = '不证明文件内容未改';
const LEGACY: Record<string, string> = { '主工作区未改': MAIN_GIT_CHECK };
/** Server text (result notices for the controller, room records) — the names the role prompt uses. */
export function checkDisplayName(name: string): string { return LEGACY[name] ?? name; }
// v4.1 .pop: plain-language names, client display only — the ledger, the controller's notices and
// the records keep checkDisplayName. 末行格式 checks only the last line, so the name claims no more.
const UI_NAMES: Record<string, string> = { '结果文件新鲜': '回报文件是本轮新写的', '末行格式': '回报末行格式' };
export function checkUiName(name: string): string { return UI_NAMES[name] ?? checkDisplayName(name); }
