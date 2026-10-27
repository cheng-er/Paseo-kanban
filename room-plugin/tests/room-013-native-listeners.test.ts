import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// React Native defines a global `window` without addEventListener; calling it unguarded breaks the whole phone page.
test('client code never calls window/document listeners without checking the method exists', () => {
  const dir = path.join(import.meta.dirname, '..', 'client');
  const bad: string[] = [];
  for (const name of fs.readdirSync(dir).filter(f => /\.tsx?$/.test(f))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const m of text.matchAll(/\b(win|window|doc)\?\.(add|remove)EventListener\(/g)) bad.push(`${name}: ${m[0]}`);
  }
  assert.deepEqual(bad, []);
});
