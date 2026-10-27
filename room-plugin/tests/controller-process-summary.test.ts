import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { execFileSync } from 'node:child_process';

test('A-B1/R508: production Identity tolerates quoted Claude wrappers and shell metacharacters', { skip: process.platform !== 'win32' }, () => {
  const source = fs.readFileSync(new URL('../server/adapter/processes.ps1', import.meta.url), 'utf8');
  const identity = source.slice(source.indexOf('  function Identity('), source.indexOf('  function Same('));
  const commands = ['"C:\\测试\\claude.CMD" --print', 'cmd.exe /d /s /c ""C:\\测试\\claude.CMD" --print"', 'cmd.exe /c ""C:\\测试\\claude.CMD" --arg <input> | output"', 'cmd.exe --arg=bad<input>|output.js tail'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-summary-'));
  try {
    const file = path.join(dir, 'summary.ps1');
    fs.writeFileSync(file, '\uFEFF[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)\n$ErrorActionPreference="Stop"\n' + identity + '\n$items = $env:ROOM_SUMMARY_INPUT | ConvertFrom-Json\n@($items | ForEach-Object { Identity ([pscustomobject]@{ CommandLine=$_; Name="cmd.exe"; ProcessId=42; CreationDate=[DateTime]::UtcNow }) }) | ConvertTo-Json -Compress\n');
    const values = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-File', file], { windowsHide: true, encoding: 'utf8', env: { ...process.env, ROOM_SUMMARY_INPUT: JSON.stringify(commands) } }));
    assert.equal(values.length, 4);
    for (const v of values) { assert.match(v.summary, /^cmd.exe(?: claude.CMD)?$/); assert.equal(v.command_hash.length, 64); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
