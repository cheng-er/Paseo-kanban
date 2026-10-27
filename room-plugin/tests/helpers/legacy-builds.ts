// 0.9 (T350): the engines that wrote the records now in the field — 0.7.0, 0.7.1 and 0.8.0 —
// materialized from immutable commits exactly the way legacy-0.7.0.ts materializes 0.7.0 (same
// cache directory under the git-ignored probe/out, same publish-by-rename), so a test writes a
// record with the real old code and then loads and continues it with the current code.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Plugin version → the commit that shipped it (0.8.0 = master 7e080b4, the build deployed before 0.9). */
export const LEGACY_BUILDS = {
  '0.7.0': 'dde3102a29e70d440240689153ed2dad23bc6b76',
  '0.7.1': 'b2ba7690226b75c479dbae99f05f092644bbe428',
  '0.8.0': '7e080b490c5135f30ee1d25cc2b4103609dde09e',
} as const;
/**
 * 0.10 (T400): 0.9.0 = master 22ae78a, the build 0.10 starts from. Kept apart from LEGACY_BUILDS
 * because T350 asserts 0.8-era behavior (the first 0.9 package opens an old session) that a 0.9.0
 * record no longer shows.
 */
export const LEGACY_09 = { '0.9.0': '22ae78a6da77ec552d1355edb143196d3df9c817' } as const;
export type LegacyVersion = keyof typeof LEGACY_BUILDS | keyof typeof LEGACY_09;
const COMMITS: Record<LegacyVersion, string> = { ...LEGACY_BUILDS, ...LEGACY_09 };

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repository = path.dirname(pluginRoot);

function git(args: string[], commit: string): Buffer {
  try { return execFileSync('git', args, { cwd: repository, maxBuffer: 8 * 1024 * 1024, windowsHide: true }); }
  catch (cause) { throw new Error(`Cannot load the fixed test baseline ${commit}; this checkout needs Git and that commit in its history.`, { cause }); }
}

function publish(file: string, body: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body);
  try { fs.renameSync(tmp, file); }
  catch (error) {
    if (!fs.existsSync(file) || !fs.readFileSync(file).equals(Buffer.from(body))) throw error;
    fs.unlinkSync(tmp);
  }
}

function materialize(commit: string): string {
  const root = path.join(pluginRoot, 'probe', 'out', 'legacy', commit, 'room-plugin');
  const ready = path.join(root, '.ready');
  if (fs.existsSync(ready)) return root;
  const paths = git(['ls-tree', '-r', '-z', '--name-only', commit, '--',
    'room-plugin/server', 'room-plugin/shared', 'room-plugin/data', 'room-plugin/templates',
    'room-plugin/tests/helpers', 'room-plugin/package.json', 'room-plugin/paseo-plugin.json',
  ], commit).toString('utf8').split('\0').filter(Boolean);
  if (!paths.includes('room-plugin/server/engine.ts')) throw new Error(`The test baseline ${commit} has no room engine`);
  for (const name of paths) {
    const target = path.resolve(root, name.slice('room-plugin/'.length));
    const within = path.relative(root, target);
    if (!name.startsWith('room-plugin/') || within.startsWith('..') || path.isAbsolute(within)) throw new Error(`Invalid path in the test baseline: ${name}`);
    publish(target, git(['show', `${commit}:${name}`], commit));
  }
  publish(ready, commit + '\n');
  return root;
}

/** One module of the old version's source, e.g. `shared/core/relay.ts`, typed as the caller says. */
export async function legacyModule<T>(version: LegacyVersion, relative: string): Promise<T> {
  return await import(pathToFileURL(path.join(materialize(COMMITS[version]), relative)).href) as T;
}

type TaskHelpers = typeof import('./task.ts');
type FakeHelpers = typeof import('./fake.ts');

/**
 * The old version's own test helpers (service, spec, open, act, drive, idle, closedRelay,
 * taskResponder) and FakeDaemon. Their types are the current ones; execution is the old code.
 */
export async function legacyBuild(version: LegacyVersion): Promise<{ task: TaskHelpers; FakeDaemon: FakeHelpers['FakeDaemon'] }> {
  const root = materialize(COMMITS[version]);
  const task = await import(pathToFileURL(path.join(root, 'tests/helpers/task.ts')).href) as TaskHelpers;
  const fake = await import(pathToFileURL(path.join(root, 'tests/helpers/fake.ts')).href) as FakeHelpers;
  return { task, FakeDaemon: fake.FakeDaemon };
}
