import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {URL} from 'node:url';
import {CONTRACT_VERSION} from '../shared/version.ts';

test('T745 quick smoke reads the shared wire version and cannot silently report NaN',()=>{
 const source=fs.readFileSync(new URL('../tools/smoke.mjs',import.meta.url),'utf8');
 const file=source.match(/path\.join\(HERE, '\.\.', 'shared', '([^']+)'\)/)?.[1];
 assert.equal(file,'version.ts');
 const version=fs.readFileSync(new URL('../shared/'+file,import.meta.url),'utf8');
 const expected=Number(version.match(/CONTRACT_VERSION\s*=\s*(\d+)/)?.[1]);
 assert.ok(Number.isSafeInteger(expected));assert.equal(expected,CONTRACT_VERSION);
});
