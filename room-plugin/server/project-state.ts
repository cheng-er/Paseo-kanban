// Project state at delivery and around verification (R12, R13). Git projects: HEAD,
// `git status --porcelain` and a digest of the working diff, plus the digest of every
// file git lists as changed or untracked. Other projects: every file and its digest.
// Room record directories are always left out: this room's and those of other rooms on the same project.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Artifact, CodeState } from '../shared/core/record.ts';
import { sha256 } from './store.ts';

const DEFAULT_MAX_FILES = 20000;
/** Tests set a small limit to reach the truncation branch (R14). */
export let MAX_FILES = DEFAULT_MAX_FILES;
export function setMaxFilesForTests(limit: number): void { MAX_FILES = limit > 0 ? limit : DEFAULT_MAX_FILES; }

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function inside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

interface Unreadable { count: number }

function hashFile(file: string, failures: Unreadable): string {
  try { return sha256(fs.readFileSync(file)); } catch { failures.count++; return 'unreadable'; }
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * recordDirs: every room record directory to leave out (this room's and those of other rooms
 * on the same project). baseHead (R95): the head an earlier capture recorded; when the git head
 * has moved since then, the committed changes in between are collected too. `null` means the
 * earlier capture saw a repository with no commits yet; `undefined` collects nothing.
 */
export function captureProjectState(projectDir: string, recordDirs: string | readonly string[], baseHead?: string | null): CodeState {
  if (!fs.existsSync(projectDir)) return { kind: 'missing', error: `项目目录不存在：${projectDir}` };
  const excludes = [...new Set((typeof recordDirs === 'string' ? [recordDirs] : recordDirs).map(d => path.resolve(d)))];
  const failures: Unreadable = { count: 0 };
  try {
    const top = git(projectDir, ['rev-parse', '--show-toplevel']).trim();
    let head: string | null = null;
    try { head = git(projectDir, ['rev-parse', 'HEAD']).trim(); } catch { head = null; }
    const specs = excludes.filter(d => inside(top, d)).map(d => path.relative(top, d).replace(/\\/g, '/')).filter(Boolean).map(rel => `:(exclude)${rel}`);
    const pathspec = specs.length ? ['--', '.', ...specs] : [];
    const porcelain = git(projectDir, ['status', '--porcelain=v1', '--untracked-files=all', ...pathspec]).split('\n').filter(Boolean).sort();
    const diff = head ? git(projectDir, ['diff', 'HEAD', ...pathspec]) : '';
    const files: Artifact[] = porcelain.map(line => {
      const name = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()!;
      const abs = path.join(top, name);
      return { path: name, sha256: fs.existsSync(abs) && fs.statSync(abs).isFile() ? hashFile(abs, failures) : 'deleted' };
    });
    // R95: a commit between the two captures is invisible to the worktree scan; list it on its own.
    let committed: CodeState['committed'];
    if (baseHead !== undefined && head !== baseHead) {
      const base = baseHead ?? EMPTY_TREE;
      try {
        const rows = git(projectDir, ['diff', '--name-status', '--no-renames', base, 'HEAD', ...pathspec]).split('\n').filter(Boolean);
        committed = {
          base: baseHead,
          changes: rows.map(row => {
            const [status, name] = row.split('\t');
            return { path: name, change: status.startsWith('A') ? 'added' as const : status.startsWith('D') ? 'removed' as const : 'modified' as const };
          }),
          error: null,
        };
      } catch (error) {
        committed = { base: baseHead, changes: null, error: `提交历史读取失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
      }
    }
    return { kind: 'git', head, porcelain, porcelain_sha256: sha256(porcelain.join('\n')), diff_sha256: sha256(diff), files, truncated: false, unreadable: failures.count, committed };
  } catch {
    const files: Artifact[] = [];
    // R14: hitting the limit means this state describes only part of the project; say so.
    let truncated = false;
    const walk = (dir: string) => {
      if (files.length >= MAX_FILES) { truncated = true; return; }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (excludes.some(d => inside(d, abs)) || entry.name === '.git') continue;
        if (entry.isDirectory()) walk(abs);
        else if (entry.isFile()) files.push({ path: path.relative(projectDir, abs).replace(/\\/g, '/'), sha256: hashFile(abs, failures) });
        if (files.length >= MAX_FILES) { truncated = true; return; }
      }
    };
    try { walk(projectDir); } catch (error) { return { kind: 'missing', error: error instanceof Error ? error.message : String(error) }; }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { kind: 'files', files, truncated, unreadable: failures.count };
  }
}

/** R14: the same sentence the host and the verifier see when a scan was incomplete. */
export function completenessNote(state: CodeState): string {
  const parts: string[] = [];
  if (state.truncated) parts.push(`采集不完整（达到 ${MAX_FILES} 个文件上限）`);
  if (state.unreadable) parts.push(`${state.unreadable} 个文件无法读取`);
  return parts.join('；');
}

export function describeCodeState(state: CodeState): string {
  const note = completenessNote(state);
  const tail = note ? `；${note}` : '';
  if (state.kind === 'git') return `git HEAD ${state.head ?? '（无提交）'}；未提交改动 ${state.porcelain?.length ?? 0} 项；status 摘要 ${state.porcelain_sha256?.slice(0, 12)}；diff 摘要 ${state.diff_sha256?.slice(0, 12)}${tail}`;
  if (state.kind === 'files') return `非 git 目录：${state.files?.length ?? 0} 个文件${tail}`;
  return `无法读取项目状态：${state.error ?? ''}`;
}
