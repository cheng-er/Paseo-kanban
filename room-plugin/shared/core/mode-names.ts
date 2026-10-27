// F4-mode: the plugin's own names for permission modes, so the same mode reads the same in every
// tier, whichever provider runs it. Ids come from the host's provider manifests (Claude, Codex)
// and the ACP mode lists the test daemon reported (Devin). Unknown ids fall back to the host label.

/** Same mode under different ids → one name. */
const BY_MODE: Record<string, string> = {
  bypassPermissions: '跳过授权',
  bypass: '跳过授权',
  acceptEdits: '自动接受改动',
  'accept-edits': '自动接受改动',
  plan: '只规划',
  ask: '每次询问',
  smart: '自动判断',
  dontAsk: '未授权即拒绝',
  'auto-review': '自动审核',
  'full-access': '完全访问',
  'read-only': '只读',
};

/** Ids that mean different things per provider. */
const BY_PROVIDER: Record<string, Record<string, string>> = {
  claude: { default: '每次询问', auto: '自动判断' },
  codex: { auto: '默认权限' },
};

/** The display name for a permission mode; `hostLabel` (the host's own name) is the fallback. */
export function modeDisplayName(provider: string, mode: string | null, hostLabel?: string | null): string {
  if (mode === null) return hostLabel?.trim() || '无模式';
  return BY_PROVIDER[provider]?.[mode] ?? BY_MODE[mode] ?? (hostLabel?.trim() || mode);
}
