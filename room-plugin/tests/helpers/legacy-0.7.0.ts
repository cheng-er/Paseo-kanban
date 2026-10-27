// Upgrade tests need the actual 0.7.0 engine, regardless of the checkout's branch or directory.
// Materialize only its source/config/test helpers from this immutable Git commit. The existing
// probe/out cache is ignored by Git, excluded from deployment/typecheck, and inherits this
// plugin's dependencies without creating another worktree or node_modules link.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LEGACY_COMMIT = 'dde3102a29e70d440240689153ed2dad23bc6b76';
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repository = path.dirname(pluginRoot);
export const legacyRoot = path.join(pluginRoot, 'probe', 'out', 'legacy', LEGACY_COMMIT, 'room-plugin');
const ready = path.join(legacyRoot, '.ready');

function git(args: string[]): Buffer {
  try { return execFileSync('git', args, { cwd: repository, maxBuffer: 8 * 1024 * 1024, windowsHide: true }); }
  catch (cause) { throw new Error(`Cannot load the fixed 0.7.0 test baseline ${LEGACY_COMMIT}; this checkout needs Git and that commit in its history.`, { cause }); }
}

// Independent test files can initialize this cache concurrently. Each file is published by
// rename, so no importer ever sees a partially written module; all writers use identical blobs.
function publish(file: string, body: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body);
  try { fs.renameSync(tmp, file); }
  catch (error) {
    // Windows can deny replacing a file another worker is opening. An identical published blob
    // already satisfies this write; a different/missing file remains a real error.
    if (!fs.existsSync(file) || !fs.readFileSync(file).equals(Buffer.from(body))) throw error;
    fs.unlinkSync(tmp);
  }
}

if (!fs.existsSync(ready)) {
  const paths = git(['ls-tree', '-r', '-z', '--name-only', LEGACY_COMMIT, '--',
    'room-plugin/server', 'room-plugin/shared', 'room-plugin/data', 'room-plugin/templates',
    'room-plugin/tests/helpers', 'room-plugin/package.json', 'room-plugin/paseo-plugin.json',
  ]).toString('utf8').split('\0').filter(Boolean);
  if (!paths.includes('room-plugin/server/engine.ts')) throw new Error('The legacy test baseline has no room engine');
  for (const name of paths) {
    const relative = name.slice('room-plugin/'.length);
    const target = path.resolve(legacyRoot, relative);
    const within = path.relative(legacyRoot, target);
    if (!name.startsWith('room-plugin/') || within.startsWith('..') || path.isAbsolute(within)) {
      throw new Error(`Invalid path in the legacy test baseline: ${name}`);
    }
    publish(target, git(['show', `${LEGACY_COMMIT}:${name}`]));
  }
  publish(ready, LEGACY_COMMIT + '\n');
}

type TaskHelpers = typeof import('./task.ts');
type FakeHelpers = typeof import('./fake.ts');
type Adapter = typeof import('../../server/adapter/paseo.ts');
const task = await import(pathToFileURL(path.join(legacyRoot, 'tests/helpers/task.ts')).href) as TaskHelpers;
const fake = await import(pathToFileURL(path.join(legacyRoot, 'tests/helpers/fake.ts')).href) as FakeHelpers;
const adapter = await import(pathToFileURL(path.join(legacyRoot, 'server/adapter/paseo.ts')).href) as Adapter;

// These are the stable helper signatures used by the upgrade fixtures; execution comes from
// the fixed snapshot above, not the current implementation whose types describe this interface.
export const { service, spec, open, act, drive, taskResponder } = task;
export const FakeDaemon = fake.FakeDaemon;
export type FakeDaemon = InstanceType<FakeHelpers['FakeDaemon']>;
export const SendError = adapter.SendError;
