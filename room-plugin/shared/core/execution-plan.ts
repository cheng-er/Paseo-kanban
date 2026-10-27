/** Names and explicit stage entry are the entire minimal plan protocol. */
export interface PlanItem { id: string; title: string }
export interface PlanStage { id: string; title: string; items: PlanItem[] }
export interface PlanDefinition { version: 1; title?: string; stages: PlanStage[] }
export interface ExecutionPlan { revision: number; definition: PlanDefinition; active: number | null; completed: number[]; readyHint: string | null }

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`${label} 必须是对象`);
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: string[], label: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw Error(`${label} 不支持字段 ${key}`);
}
function title(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120) throw Error(`${label} 应为 1–120 字`);
  return value.trim();
}
function id(value: unknown, label: string, used: Set<string>): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value) || value === 'outside' || used.has(value)) throw Error(`${label} 无效或重复`);
  used.add(value); return value;
}
export function parsePlan(value: unknown): PlanDefinition {
  const plan = object(value, '计划'); fields(plan, ['version', 'title', 'stages'], '计划');
  if (plan.version !== 1 || !Array.isArray(plan.stages) || !plan.stages.length || plan.stages.length > 32) throw Error('计划 version 必须为 1，阶段数为 1–32');
  const stageIds = new Set<string>(), itemIds = new Set<string>(); let total = 0;
  const stages = plan.stages.map((raw, n) => {
    const stage = object(raw, `阶段 ${n + 1}`); fields(stage, ['id', 'title', 'items'], '阶段');
    if (!Array.isArray(stage.items) || stage.items.length > 100) throw Error('阶段 items 必须是数组且不超过 100 条');
    total += stage.items.length; if (total > 1000) throw Error('计划线总数不能超过 1000');
    const items = stage.items.map(rawItem => {
      const item = object(rawItem, '计划线'); fields(item, ['id', 'title', 'required', 'disposition'], '计划线');
      if (item.required !== undefined && item.required !== true) throw Error('最小版计划线只支持 required:true');
      if (item.disposition !== undefined && item.disposition !== 'planned') throw Error('最小版只登记计划线名，不支持跳过');
      return { id: id(item.id, '计划线 id', itemIds), title: title(item.title, '计划线名') };
    });
    return { id: id(stage.id, '阶段 id', stageIds), title: title(stage.title, '阶段名'), items };
  });
  return { version: 1, ...(plan.title === undefined ? {} : { title: title(plan.title, '计划名') }), stages };
}
export function validatePlanChange(previous: ExecutionPlan | null, next: PlanDefinition): void {
  if (!previous?.active) return;
  for (let i = 0; i < previous.active; i++) if (next.stages[i]?.id !== previous.definition.stages[i].id) throw Error('已开始阶段不能删除或调序；请保持阶段顺序');
}
export function stageReady(plan: ExecutionPlan | null, lines: {id:string;phaseNumber?:number;done:boolean}[], pending: {input:{phaseNumber?:number};decision:boolean|null;lineId?:string}[]): boolean {
  if (!plan?.active) return false;
  const members = lines.filter(line => line.phaseNumber === plan.active);
  return members.length > 0 && members.every(line => line.done) && !pending.some(p => p.input.phaseNumber === plan.active && (p.decision === null || p.decision === true && !lines.some(l => l.id === p.lineId)));
}
