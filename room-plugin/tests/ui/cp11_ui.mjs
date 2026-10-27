import fs from 'node:fs';import path from 'node:path';
import {check,click,clickText,js,resetScreen,shot,sleep,summary,textOf,tid,ui,waitVis} from './h09.mjs';
const ROOT='D:/CCSwitch/RemoteAgent/room-0.11-test';
const fixtures=JSON.parse(fs.readFileSync(path.join(ROOT,'evidence/ui-11-rooms.json'),'utf8'));
async function open(scene){const name=`room-test-11-${scene}`;if(await tid('controller-room')){await click('controller-back');await sleep(600);}if(!(await tid('room-list-page')))await click('plugin-sidebar-discussion-room-rooms');if(!(await waitVis('room-list-page')))throw Error('Room list missing');await click(scene==='overview'?'room-tabs-closed':'room-tabs-active');await sleep(400);for(let n=0;n<4;n++){await click(`room-row-${name}`);if(await waitVis('controller-room',6000))break;}if(!(await tid('controller-room')))throw Error('Controller missing '+name);if(!(await textOf('controller-room')).includes(name))throw Error('Unexpected room');await sleep(400);}
try{
  await resetScreen();await ui('bounds',{width:1500,height:1000});await open('overview');
  check('T513 历史总控双栏、模型、动作、轮次条',await tid('controller-line-L1')&&await tid('controller-line-L2')&&(await textOf('controller-room')).includes('跑测试'));
  await shot('step-2_overview');await click('dispatch-sheet-L1');check('T513 派活单三块及冻结参数',await waitVis('controller-dispatch-sheet')&&(await textOf('controller-dispatch-sheet')).includes('派出前核对'));await shot('step-3_dispatch');await clickText('关闭');
  await open('result');check('T513 四项核对和待送托盘',(await textOf('controller-room')).includes('结果核对')&&await tid('controller-send-now'));await shot('step-4_result');await click('controller-send-now');check('G9 强送说明待批准请求数量',(await textOf('controller-confirm')).includes('0 个待批准'));await shot('send-now_confirmation');await clickText('取消');
  await open('rework');check('T513 返工保留轮次条',(await textOf('controller-line-L1')).includes('r2'));await shot('step-5_rework');
  await open('interrupted');check('T513 被打断直接给续接与重开入口',await tid('resume-L1')&&await tid('restart-L1'));await shot('step-6_interrupted');
  await open('residual');check('T513 残留进程与逐个勾选',(await textOf('controller-line-L1')).includes('10101'));await shot('step-7_residual');
  await click('controller-rules-open');check('T513 规则表五档、临时指令、规矩',await waitVis('controller-rules')&&(await textOf('controller-rules')).includes('高风险'));await shot('step-8_rules');await click('tier-edit-1');check('T513 动态模型和原生提供方',await waitVis('controller-tier-config-model-gpt-6.1-sol')&&await tid('controller-tier-config-prov-devin'));await shot('rule_config');await click('controller-tier-config-done');await clickText('返回总控房间');
  if(await tid('controller-rules'))await ui('key',{key:'Escape'});
  if(await tid('controller-rules'))await js(`const e=document.querySelector('[aria-label="返回总控房间"]');e?.click();return !!e;`);
  await open('pending');check('T513 待同意卡片和横幅',await tid('controller-approve')&&await tid('controller-reject'));await shot('pending_approval');
  await open('result');await click('controller-line-L1');check('T513 详情包含轮次、回报和只读文件',await waitVis('controller-detail')&&(await textOf('controller-detail')).includes('DELIVERY.md'));await shot('line_detail');await ui('key',{key:'Escape'});
  await ui('theme',{theme:'dark'});await shot('dark_controller');await ui('emulate',{width:390,height:844});await sleep(1500);
  if(!(await tid('controller-room'))){await js(`const b=[...document.querySelectorAll('[role="button"]')].find(e=>e.getAttribute('aria-label')==='打开菜单');b?.click();return !!b;`);await click('plugin-sidebar-discussion-room-rooms');await open('result');}
  check('T513 390 分段切换',await tid('controller-tabs')&&await js('return innerWidth===390;'));await shot('phone_chat_dark');await clickText('任务线 2');await shot('phone_lines_dark');await click('controller-line-L1');check('T513 窄屏详情为整页',await waitVis('controller-detail'));await shot('phone_detail_dark');
  const overflow=await js(`return [...document.querySelectorAll('[data-testid]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.right>innerWidth+1;}).map(e=>e.dataset.testid);`);check('T513 窄屏控件不横向溢出',overflow.length===0,JSON.stringify(overflow));
  await ui('theme',{theme:'light'});await ui('bounds',{width:1182,height:860});
}catch(e){check('T513 script',false,e.message);}finally{process.exitCode=summary();}
