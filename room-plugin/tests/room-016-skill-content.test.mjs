import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseArgs} from '../commands/room-line.mjs';
import {TASK_ACTIONS,TASK_USAGE} from '../shared/core/tasks.ts';

const skill=fs.readFileSync(new URL('../skills/room-line/SKILL.md',import.meta.url),'utf8');
const room='11111111-2222-4333-8444-555555555555';
const tokens=line=>[...line.matchAll(/"([^"]*)"|([^\s]+)/g)].map(match=>match[1]??match[2]);

test('0.16.0 skill has valid ownership metadata, LF bytes and at most 200 lines',()=>{
 assert.match(skill,/^---\nname: room-line\ndescription: [^\n]+\nmetadata:\n  owner: discussion-room\n---\n/);
 assert.ok(skill.trimEnd().split('\n').length<=200);assert.ok(!Buffer.from(skill).includes(13));assert.doesNotMatch(skill,/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
});

test('0.16.0 skill documents legal verbs only; every baseline example parses with the real CLI',()=>{
 const documented=new Set([...skill.matchAll(/\broom-line (\w+)/g)].map(match=>match[1]));
 for(const verb of documented){if(verb==='ask'){assert.match(skill,/问用户（0\.16\.0 起）/);continue;}assert.doesNotThrow(()=>parseArgs(verb==='health'?['health']:verb==='who'?['who','--workdir','D:/copy']:verb==='plan'?['plan','enter','1','--room',room]:verb==='task'?['task','ls','--room',room]:verb==='dispatch'?['dispatch','--brief','D:/brief.md','--tier','照做','--workdir','D:/copy','--title','任务','--room',room]:['rework','review'].includes(verb)?[verb,'L1','--brief','D:/brief.md','--room',room]:[verb,'L1','--room',room]),verb);}
 const examples=[...skill.matchAll(/例：`room-line ([^`]+)`/g)].map(match=>tokens(match[1].replaceAll('<房间UUID>',room)));
 assert.equal(examples.length,23);
 for(const args of examples){
  if(args[0]==='ask'){
   // 0.16.0 skill: ask is implemented in wp8; this branch must not patch its CLI or template.
   assert.deepEqual(args,['ask','采用哪种修复范围？','--option','A=只修导出','--option','B=同时调整界面','--recommend','A','--task','T3','--room',room]);continue;
  }
  assert.doesNotThrow(()=>parseArgs(args),args.join(' '));
 }
 for(const action of TASK_ACTIONS){assert.ok(examples.some(args=>args[0]==='task'&&args[1]===action),TASK_USAGE[action]);assert.ok(skill.includes('room-line '+TASK_USAGE[action].replace(/（[^）]*）/g,'')),TASK_USAGE[action]);}
});



test('0.16.0 fix C04 README documents batch features, install effects and rollback cleanup',()=>{
 const readme=fs.readFileSync(new URL('../README.md',import.meta.url),'utf8');
 for(const phrase of ['0.15.5','todo','卡住','派生','归档','弹层','提问','预览','ROOM_SKILL_INSTALL=0','ROOM_SKILL_INSTALL=1','.claude','CODEX_HOME','.agents','移除技能','回滚到 0.16 以前'])assert.ok(readme.includes(phrase),phrase);
 assert.ok(!readme.includes('shell-test-fake'));
});
test('0.16.0 fix C05 ask and dispatch guidance matches actual plugin receipts',()=>{
 assert.match(skill,/档位在「任务台设置」统一维护/);assert.match(skill,/dispatch \/ rework \/ restart \/ review 四个命令都接受/);
 for(const option of ['--model','--thinking','--fast','--no-fast'])assert.ok(skill.includes(option));
 assert.doesNotMatch(skill,/终验始终关闭/);assert.match(skill,/不悄悄换模型或降低思考强度/);
 assert.match(skill,/等回答期间只做不受这个问题影响的事，受影响的线先不派/);
 assert.doesNotMatch(skill,/发出后结束本轮|路径重叠 \/ 任务单不全/);
 assert.match(skill,/工作目录与任务线/);assert.match(skill,/派前自查/);
});

test('0.16.0 R1-02 README routes full TypeScript tests through the guarded runner',()=>{
 const readme=fs.readFileSync(new URL('../README.md',import.meta.url),'utf8');
 assert.doesNotMatch(readme,/node --test tests\/\*\.test\.ts/);
 assert.match(readme,/npm run test:all/);assert.match(readme,/ROOM_SKILL_INSTALL=0/);
});
