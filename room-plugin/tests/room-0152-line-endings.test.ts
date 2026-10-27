import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {loadCatalog} from '../server/config.ts';
import {tempHome} from './helpers/fake.ts';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

// O10: the repo is LF, but a checkout with core.autocrlf=true can hand CRLF templates to the
// catalogue; a role prompt must never carry the \r into the controller's prompt or the length counts.
test('O10 role templates are read as LF even when the files are CRLF',()=>{
 const env=tempHome(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'room-o10-'));
 try{
  fs.cpSync(path.join(ROOT,'templates'),path.join(dir,'templates'),{recursive:true});
  fs.mkdirSync(path.join(dir,'data'));
  for(const file of ['defaults.json','capabilities.json'])fs.copyFileSync(path.join(ROOT,'data',file),path.join(dir,'data',file));
  const role=fs.readdirSync(path.join(dir,'templates','roles')).find(file=>file.endsWith('.md'))!;
  fs.writeFileSync(path.join(dir,'templates','roles',role),'第一行\r\n第二行\r\n');
  const catalog=loadCatalog(dir);
  assert.equal(catalog.roles[role.slice(0,-3)],'第一行\n第二行\n');
  for(const [name,text] of Object.entries(catalog.roles))assert.equal(text.includes('\r'),false,`${name}.md still has CR`);
 }finally{fs.rmSync(dir,{recursive:true,force:true});env.cleanup();}
});
