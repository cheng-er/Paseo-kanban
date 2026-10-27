import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {tempHome} from './helpers/fake.ts';
test('R508/G1: provider infrastructure is excluded while real node and shell task commands stay',()=>{
  const f=tempHome();
  try {
    const helper=path.resolve(import.meta.dirname,'../server/adapter/process-family.ps1');
    const entries=[
      {Name:'node.exe',CommandLine:'node C:\\tools\\codex.js app-server'},
      {Name:'codex.exe',CommandLine:'C:\\tools\\codex.exe app-server'},
      {Name:'codex-code-mode-host.exe',CommandLine:'host'},
      {Name:'node_repl.exe',CommandLine:'repl'},
      {Name:'conhost.exe',CommandLine:'conhost'},
      {Name:'claude.exe',CommandLine:'"C:\\tools\\claude.exe" --input-format stream-json --output-format stream-json'},
      {Name:'claude.exe',CommandLine:'"C:\\tools\\claude.exe" --print test-task'},
      {Name:'devin.exe',CommandLine:'"C:\\tools\\devin.exe" acp'},
      {Name:'devin.exe',CommandLine:'"C:\\tools\\devin.exe" task-command'},
      {Name:'node.exe',CommandLine:'node C:\\work\\test-unique-hold.cjs'},
      {Name:'powershell.exe',CommandLine:'powershell -File C:\\work\\test-unique-hold.ps1'},
      {Name:'node.exe',CommandLine:'"C:\\Users\\u\\AppData\\Local\\OpenAI\\Codex\\runtimes\\cua_node\\3dd3\\bin\\node.exe" C:\\Users\\u\\AppData\\Local\\OpenAI\\Codex\\runtimes\\cua_node\\3dd3\\bin\\node_modules\\@oai\\cua-repl\\bin\\cua-repl.mjs'},
      {Name:'node.exe',CommandLine:'node C:\\work\\@oai\\cua-repl\\bin\\cua-repl.mjs'},
    ];
    const script=path.join(f.home,'process-family-test.ps1');
    fs.writeFileSync(script,`. '${helper.replaceAll("'","''")}'\n$entries='${JSON.stringify(entries).replaceAll("'","''")}' | ConvertFrom-Json\n@($entries | ForEach-Object {RoomProviderInfrastructure $_}) | ConvertTo-Json -Compress\n`);
    const result=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script],{windowsHide:true,encoding:'utf8'}));
    assert.deepEqual(result,[true,true,true,true,true,true,false,true,false,false,false,true,false]);
    fs.writeFileSync(script,`. '${helper.replaceAll("'","''")}'\n$now=[DateTime]::UtcNow\n$entries=@{}\n$entries[8]=[pscustomobject]@{ProcessId=8;ParentProcessId=1;Name='cmd.exe';CommandLine='cmd wrapper';CreationDate=$now}\n$entries[9]=[pscustomobject]@{ProcessId=9;ParentProcessId=8;Name='node.exe';CommandLine='node dynamic-acp-bridge.js';CreationDate=$now}\n$entries[10]=[pscustomobject]@{ProcessId=10;ParentProcessId=9;Name='devin.exe';CommandLine='devin.exe acp';CreationDate=$now}\n$entries[11]=[pscustomobject]@{ProcessId=11;ParentProcessId=10;Name='node.exe';CommandLine='node task-hold.cjs';CreationDate=$now}\n$entries[12]=[pscustomobject]@{ProcessId=12;ParentProcessId=8;Name='powershell.exe';CommandLine='powershell task-hold.ps1';CreationDate=$now}\n$r=RoomProviderRuntimePidSet $entries @([pscustomobject]@{pid=8})\n@($r.Keys | Sort-Object) | ConvertTo-Json -Compress\n`);
    assert.deepEqual(JSON.parse(execFileSync('powershell.exe',['-NoProfile','-File',script],{windowsHide:true,encoding:'utf8'})),[8,9,10]);
    fs.appendFileSync(script,"\n$entries[13]=[pscustomobject]@{ProcessId=13;ParentProcessId=12;Name='conhost.exe';CommandLine='conhost';CreationDate=$now}\n$r=RoomProviderRuntimePidSet $entries @([pscustomobject]@{pid=8})\n@($r.Keys | Sort-Object) | ConvertTo-Json -Compress\n");
    assert.deepEqual(execFileSync('powershell.exe',['-NoProfile','-File',script],{windowsHide:true,encoding:'utf8'}).trim().split(/\r?\n/).map(s=>JSON.parse(s)),[[8,9,10],[8,9,10]]);
  } finally {f.cleanup();}
});
