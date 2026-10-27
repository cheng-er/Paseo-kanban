import { miniReact, loadSource } from './mini-react.ts';

export const taskPalette = { narrow:true, t: { fg: 'fg', fg2: 'fg2', muted: 'muted', faint: 'faint', warn: 'warn', warnSoft: 'warnSoft', danger: 'danger', accent: 'accent', ok: 'ok', surface: 'surface', surface2: 'surface2', border: 'border' }, row: {}, small: {}, strong: {}, title: {}, mono: {}, body: {} };

/** Keep business components real; only native/host UI controls are inspection boundaries. */
export function taskBoardRuntime() {
  const mr = miniReact();
  const ui: any = { usePalette: () => taskPalette, StatusChip:(p:any)=>({type:'Text',props:{testID:p.testID,style:{color:p.color},children:p.label}}) };
  for (const name of ['BusinessGate', 'Button', 'Field', 'MenuButton', 'Pill', 'Check', 'Tile']) ui[name] = name;
  ui.Sheet = (props: any) => props.open ? { type: 'Sheet', props: { ...props, children: [props.children, props.footer] } } : null;
  const mod = loadSource('client/task-board.tsx', {
    react: mr.react, 'react/jsx-runtime': mr.jsxRuntime,
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
    '@getpaseo/plugin/client/react-native': { Icon: 'Icon', ScrollView: 'ScrollView' },
  }, { 'client/motion-ui.tsx': {ActionButton:'Button',MotionMenuButton:'MenuButton',MotionSheet:(p:any)=>p.open?{type:'Sheet',props:p}:null,Collapse:(p:any)=>p.open?p.children:null,FadeSwap:(p:any)=>p.children,DisclosureArrow:(p:any)=>p.children,ProgressSegment:'ProgressSegment'},'client/ui.tsx': ui, 'client/back.ts': { useBackClose() {} } });
  return { mr, mod };
}

/** Existing shallow panel/page harnesses expand the new subtree with isolated real hooks. */
export function taskBoardBoundary() {
  const names = ['TaskBoard', 'TaskStatsLine', 'TaskDetail'];
  const imports = Object.fromEntries(names.map(name => [name, 'RealTask:' + name]));
  const runtimes = new Map<string, ReturnType<typeof taskBoardRuntime>>();
  function plain(node: any): any {
    if (Array.isArray(node)) return node.map(plain);
    if (!node || typeof node !== 'object') return node;
    if ('out' in node) return plain(node.out);
    return { ...node, props: { ...node.props, children: plain(node.props?.children) } };
  }
  function expand(node: any, path = 'root'): any {
    if (Array.isArray(node)) return node.map((n, i) => expand(n, path + '/' + (n?.key ?? i)));
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'string' && node.type.startsWith('RealTask:')) {
      let runtime = runtimes.get(path);
      if (!runtime) { runtime = taskBoardRuntime(); runtimes.set(path, runtime); }
      const name = node.type.slice('RealTask:'.length);
      if (typeof runtime.mod[name] !== 'function') throw Error('Missing task component ' + name);
      return plain(runtime.mr.render({ type: runtime.mod[name], props: node.props }));
    }
    return { ...node, props: { ...node.props, children: expand(node.props?.children, path + '/' + String(node.type)) } };
  }
  return { imports, expand };
}
