import test from 'node:test';
import {CONTRACT_VERSION} from '../shared/version.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('T510: every real CLI entry emits JSON and exits correctly for successful and rejected RPCs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'room-line-cli-'));
  try {
    const command = path.join(root, 'commands', 'room-line.mjs'), sdk = path.join(root, 'node_modules', '@getpaseo', 'client', 'dist');
    fs.mkdirSync(path.dirname(command), { recursive: true }); fs.mkdirSync(sdk, { recursive: true });
    fs.copyFileSync(new URL('../commands/room-line.mjs', import.meta.url), command);
    fs.mkdirSync(path.join(root,'shared'));fs.copyFileSync(new URL('../shared/version.ts',import.meta.url),path.join(root,'shared','version.ts'));
    fs.mkdirSync(path.join(root,'shared','core'));fs.copyFileSync(new URL('../shared/core/questions.ts',import.meta.url),path.join(root,'shared','core','questions.ts'));fs.copyFileSync(new URL('../shared/core/tasks.ts',import.meta.url),path.join(root,'shared','core','tasks.ts'));
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ daemon: { listen: '127.0.0.1:0' } }));
    // Only the daemon boundary is replaced. The real CLI parsing, receipt, stdout and exit paths run.
    fs.writeFileSync(path.join(sdk, 'daemon-client.js'), `exports.DaemonClient = class {
      async connect() {} async close() {}
      async invokePluginRpc(plugin, method, input) {
        if (method==='room.health')return {contractVersion:${CONTRACT_VERSION}};
        if(input.contractVersion!==${CONTRACT_VERSION})throw Error('missing CLI wire version');
        if (process.env.TEST_REJECT === '1') return {ok:false,error:'测试拒绝：总控身份不符'};
        return {ok:true,line:input.line,agentId:null,status:'ready',commandId:input.requestId,callerId:input.callerId};
      }
    };`);
    const run = (args, reject = false) => spawnSync(process.execPath, [command, ...args, '--home', root], { encoding: 'utf8', env: { ...process.env, PASEO_AGENT_ID: 'caller-1', TEST_REJECT: reject ? '1' : '0' } });
    for (const name of ['dispatch','rework','review','resume','restart','stop','done','abandon','status']) {
      const args = [name, ...(!['dispatch','status'].includes(name) ? ['L1'] : []), '--room','11111111-2222-4333-8444-555555555555', ...(['dispatch','rework','review'].includes(name) ? ['--brief',path.resolve('brief.md')] : []), ...(name === 'dispatch' ? ['--tier','标准','--workdir',path.resolve('copy'),'--title','任务'] : [])];
      const success = run(args); assert.equal(success.status, 0, success.stderr); assert.equal(success.stderr, '');
      const json = JSON.parse(success.stdout); assert.equal(json.ok,true); assert.equal(json.callerId,'caller-1'); assert.match(json.commandId,/^line-/);
      const failure = run(args,true); assert.equal(failure.status,1); assert.equal(failure.stdout,''); assert.match(failure.stderr,/总控身份不符/);
    }
    const missing = run(['status']); assert.equal(missing.status,1); assert.match(missing.stderr,/必须带 --room/); assert.equal(missing.stdout,'');
    const invalid = run(['status','--room','room-1']); assert.equal(invalid.status,1); assert.match(invalid.stderr,/房间编号不是有效 UUID/); assert.doesNotMatch(invalid.stderr,/Zod|invalid_format/); assert.equal(invalid.stdout,'');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
