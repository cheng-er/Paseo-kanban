#!/usr/bin/env node
// O02: two test layers. `fast` is the default daily run (controller / task-board and everything that is
// not multi-party discussion); `legacy` is the frozen 0.7–0.10 discussion suite listed in tests/LEGACY.txt;
// `all` runs both. The lists are checked by tests/test-layers.test.ts, not assembled by hand here.
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TESTS = path.join(ROOT, 'tests');
const MODES = ['fast', 'legacy', 'all'];
const mode = process.argv[2] ?? 'fast';
if (!MODES.includes(mode)) {
  console.error(`用法：node tools/run-tests.mjs ${MODES.join('|')}`);
  process.exit(2);
}
const all = readdirSync(TESTS).filter(name => /\.test\.(ts|mjs)$/.test(name)).sort();
const legacy = readFileSync(path.join(TESTS, 'LEGACY.txt'), 'utf8').split('\n')
  .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
const legacySet = new Set(legacy), missing = legacy.filter(name => !all.includes(name));
if (missing.length) {
  console.error(`tests/LEGACY.txt 列了不存在的文件：${missing.join('、')}`);
  process.exit(2);
}
if (legacySet.size !== legacy.length) {
  console.error('tests/LEGACY.txt 有重复条目');
  process.exit(2);
}
const files = mode === 'all' ? all : mode === 'legacy' ? all.filter(name => legacySet.has(name)) : all.filter(name => !legacySet.has(name));
console.log(`[${mode}] ${files.length} 个测试文件`);
const child = spawn(process.execPath, ['--test', ...files.map(name => `tests/${name}`)], {cwd: ROOT, stdio: 'inherit', env: {...process.env,ROOM_SKILL_INSTALL:'0'}});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on('error', error => { console.error(error); process.exit(1); });
