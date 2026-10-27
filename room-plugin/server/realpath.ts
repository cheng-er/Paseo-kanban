import fs from 'node:fs';
import path from 'node:path';

// 0.15.6: archive Git checks and path comparisons must share the same vanished-path rule.
export function isVanishedPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * 0.14.3 (R02): the canonical form of a directory path. A directory that no longer exists — the
 * host can still list a deleted folder, and old lines can name vanished workspaces — compares by
 * its resolved path, the 0.14.2 compatibility. Any other realpath failure means the path's identity
 * cannot be verified; it must propagate so overlap and aliasing checks never degrade silently into
 * a literal string compare.
 */
export function realpathOrVanished(dir: string): string {
  const resolved = path.resolve(dir);
  try { return fs.realpathSync.native(resolved); }
  catch (error) {
    if (isVanishedPathError(error)) return resolved;
    throw error;
  }
}
