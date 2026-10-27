// F4: test hosts must be as strict as the real Paseo host. These rules are copied from the
// host bundle served by the test daemon (plugin button store `validateButton`/`requireButtonId`,
// `addComposerPill`, and the client context's `addScreen`). Web and phone hosts share them;
// on the phone a throw from `update` is fatal (the app exits), so a lenient mock hides crashes.

const ID = /^[a-z][a-z0-9-]*$/;

function requireButtonId(id: unknown): string {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error(`Invalid plugin button id: ${id}`);
  return id;
}
function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error('Plugin button visibility and disabled state must be booleans');
  return value;
}
function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Plugin button needs ${name}`);
  return value.trim();
}
function isComponent(value: unknown): boolean {
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value);
}
function icon(value: unknown): void {
  if (typeof value === 'string') { if (!value) throw new Error('Unknown icon'); return; }
  if (!isComponent(value)) throw new Error('Plugin button icon must be a Lucide name or component');
}
function behavior(b: any): any {
  switch (b?.kind) {
    case 'action': if (typeof b.onPress !== 'function') throw new Error('Plugin button action needs onPress'); return { ...b };
    case 'popover': if (!isComponent(b.Content)) throw new Error('Plugin button popover needs Content'); return { ...b };
    case 'menu': return { kind: 'menu', items: b.items.map((item: any) => item.kind === 'separator' ? { ...item } : { ...item, title: text(item.title, 'menu item title'), behavior: behavior(item.behavior) }) };
    default: throw new Error('Invalid plugin button behavior');
  }
}
export function validateButton(button: any): any {
  icon(button.icon);
  return { ...button, title: text(button.title, 'title'), label: button.label === undefined ? undefined : text(button.label, 'label'), visible: bool(button.visible, true), disabled: bool(button.disabled, false), behavior: behavior(button.behavior) };
}

export interface StrictButton { id: string; placement: 'header' | 'composer'; workspaceId: string; agentId?: string; button: any; removed: boolean; open: boolean }

/** addComposerPill / addHeaderButton with the host's checks; `update` merges then validates, like the host. */
export function strictButtons() {
  const entries: StrictButton[] = [];
  const add = (placement: 'header' | 'composer', spec: any, agentId?: string) => {
    const id = requireButtonId(spec.id);
    const workspaceId = String(spec.workspaceId ?? '').trim();
    if (!workspaceId) throw new Error('Plugin button needs a workspace');
    if (entries.some(e => !e.removed && e.placement === placement && e.id === id && e.workspaceId === workspaceId && (placement === 'header' || e.agentId === agentId))) throw new Error(`Duplicate plugin button: ${id}`);
    const entry: StrictButton = { id, placement, workspaceId, agentId, button: validateButton(spec.button), removed: false, open: false };
    entries.push(entry);
    // 0.15.5: host PluginButtonStore.update closes an open menu whenever the patch supplies behavior.
    return { update: (next: any) => { if (entry.removed) return; entry.button = validateButton({ ...entry.button, ...next });if(!entry.button.visible||entry.button.disabled||next.behavior!==undefined)entry.open=false; }, remove: () => { entry.removed = true; } };
  };
  return {
    entries,
    live: () => entries.filter(e => !e.removed),
    addHeaderButton: (spec: any) => add('header', spec),
    addComposerPill: (spec: any) => { if (!String(spec.agentId ?? '').trim()) throw new Error('Plugin composer pill needs an agent'); return add('composer', spec, String(spec.agentId).trim()); },
  };
}

/** The pill text the host draws: composer pills show `label ?? title` (host bundle, plugin button view). */
export function composerText(button: any): string { return button.label ?? button.title; }

/** client.addScreen({id,title,Component}) with the host's id/title checks; addSurface is its legacy wrapper (title = id). */
export function strictScreens() {
  const screens = new Map<string, { id: string; title: string | ((params: unknown) => string); Component: unknown }>();
  const addScreen = (spec: any) => {
    if (typeof spec !== 'object' || spec === null) throw new Error('addScreen takes { id, title, Component }');
    const id = String(spec.id ?? '').trim();
    if (!ID.test(id)) throw new Error(`Invalid screen id: ${spec.id}`);
    if (screens.has(id)) throw new Error(`Duplicate screen: ${id}`);
    let title: any;
    if (typeof spec.title === 'function') title = spec.title;
    else if (typeof spec.title === 'string' && spec.title.trim()) title = spec.title.trim();
    else throw new Error(`Screen ${id} needs a title: a non-empty string or a function of params`);
    if (!isComponent(spec.Component)) throw new Error(`Screen ${id} is not a component`);
    screens.set(id, { id, title, Component: spec.Component });
    return () => { screens.delete(id); };
  };
  return { screens, addScreen, addSurface: (id: string, Component: unknown) => addScreen({ id, title: id, Component }) };
}
