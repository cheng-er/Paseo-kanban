/** F4-I4: host / provider errors arrive in English; the room shows a Chinese explanation instead of the raw text. */
const KNOWN: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/Couldn't confirm model "([^"]+)"/i, m => `宿主没能向服务方确认模型 ${m[1]}，可能当前账号不能用它`],
  [/model[^\n]*not (?:found|available|supported)/i, () => '宿主说这个模型不可用'],
  [/rate.?limit|429/i, () => '服务方限流，稍后再试'],
  [/timed? ?out|timeout/i, () => '宿主响应超时'],
  [/ECONNREFUSED|ECONNRESET|socket hang up|connection (?:closed|refused|reset)/i, () => '和宿主的连接断了'],
];
export function hostErrorText(reason: string): string {
  for (const [pattern, say] of KNOWN) { const m = reason.match(pattern); if (m) return say(m); }
  return /[一-鿿]/.test(reason) ? reason : '宿主报错（原文见这条线的详情）';
}
