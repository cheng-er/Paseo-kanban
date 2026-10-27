export function parseModels(value) {
  if (!value) return null;
  const picks = {};
  for (const part of value.split(',')) {
    const match = /^(claude|codex)=([^,:=]+)(?::([^,:=]+))?$/.exec(part);
    if (!match || picks[match[1]]) throw Error('模型覆盖格式：claude=haiku,codex=gpt-6.1-sol:low');
    picks[match[1]] = { model: match[2], thinking: match[3] ?? null };
  }
  if (!picks.claude || !picks.codex) throw Error('模型覆盖必须同时指定 claude 和 codex');
  return picks;
}

export function resolveModel(list, pick) {
  const model = list.models.find(m => m.id === pick.model)
    ?? (pick.model === 'haiku' ? list.models.find(m => /^haiku\b/i.test(m.name)) : null);
  if (!model) throw Error(`覆盖模型 ${pick.model} 不在实时清单里`);
  if (pick.thinking && !model.thinking.some(t => t.id === pick.thinking)) throw Error(`覆盖思考强度 ${pick.thinking} 不可用`);
  return { model: model.id, thinking: pick.thinking };
}
