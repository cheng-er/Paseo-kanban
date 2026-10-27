/** Conservative transport evidence; custom provider IDs follow their configured base. */
export interface TransportEvidence { transport: 'acp' | 'non-acp' | 'unknown'; source: string }
export function providerTransport(provider: string, providers: Record<string, any> = {}, seen = new Set<string>()): TransportEvidence {
  if (seen.has(provider)) return {transport:'unknown',source:'提供方继承形成循环'};
  seen.add(provider);
  const config = providers[provider];
  const explicit = config?.transport ?? config?.adapter?.transport;
  if (explicit === 'acp' || explicit === 'non-acp') return {transport:explicit,source:'守护进程配置'};
  if (config?.extends) { const evidence=providerTransport(config.extends,providers,seen);return {...evidence,source:`${provider} 继承 ${config.extends}：${evidence.source}`}; }
  if (['acp','devin','kimi','grok','copilot'].includes(provider)) return {transport:'acp',source:'已核实的内置 ACP 接入'};
  if (['claude','codex'].includes(provider)) return {transport:'non-acp',source:'已核实的内置原生接入'};
  return {transport:'unknown',source:'没有接入类型证据，按 ACP 关闭终端'};
}
