import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
// Paseo 0.11.1 rejects the whole client bundle when a slash command name fails /^[a-z][a-z0-9-]*$/.
test('client slash command names satisfy the Paseo host rule',()=>{
 const source=fs.readFileSync(path.resolve(import.meta.dirname,'../index.client.tsx'),'utf8');
 const names=[...source.matchAll(/addSlashCommand\(\{\s*name\s*:\s*'([^']*)'/g)].map(m=>m[1]);
 assert.ok(names.length>0);
 for(const name of names)assert.match(name,/^[a-z][a-z0-9-]*$/);
});
