import { execFile } from 'node:child_process';
import path from 'node:path';
import { resolvePluginDir } from '../config.ts';
import type { ProcessIdentity } from '../../shared/core/controller.ts';
import type { ProcessOwnership } from './paseo.ts';

async function invoke<T>(input: object): Promise<T> {
  if (process.platform !== 'win32') throw Error('此平台暂不能核对任务线的进程归属');
  const script = path.join(resolvePluginDir(), 'server', 'adapter', 'processes.ps1');
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
    windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, env: { ...process.env, ROOM_PROCESS_INPUT: JSON.stringify(input) },
  }, (error, stdout) => {
    try { const result = JSON.parse(stdout.trim()); if (!result.ok) throw Error(result.error || '进程核对失败'); resolve(result.value as T); }
    catch (cause) { reject(cause instanceof SyntaxError ? Error(error ? '进程核对命令未完成' : '进程核对未返回有效结果') : cause); }
  }));
}
export function captureProcesses(home: string, agentId: string, cwd: string, previous: ProcessOwnership | null) { return invoke<ProcessOwnership>({ op: 'capture', home, agentId, cwd, previous }); }
export function residualProcesses(ownership: ProcessOwnership) { return invoke<ProcessIdentity[]>({ op: 'residual', ownership }); }
export function killOwnedProcess(identity: ProcessIdentity) { return invoke<{status:'killed'|'exited'}>({ op: 'kill', identity }); }
