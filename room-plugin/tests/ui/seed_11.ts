// Inert screenshot records; no daemon session is created or messaged.
// The running overview is closed history so restoration cannot wake fixture IDs.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {RoomStore} from '../../server/store.ts';
import {finalizeEvent,type EventDraft} from '../../shared/core/record.ts';
import {defaultControllerRules} from '../../shared/core/controller.ts';
import {validateEvents} from '../../shared/core/validate.ts';
const ROOT=path.resolve('D:/CCSwitch/RemoteAgent/room-0.11-test');
if(path.resolve(process.env.PASEO_HOME??'')!==path.join(ROOT,'paseo-home'))throw Error('Isolated home required');
const store=new RoomStore(()=>{}),ids=[];
for(const scene of ['overview','result','rework','interrupted','residual','pending']){
  const dir=path.join(ROOT,'work','ui-11',scene),records=path.join(dir,'records');fs.mkdirSync(dir,{recursive:true});
  const id=crypto.randomUUID(),rules=defaultControllerRules();
  const room=store.create(records,finalizeEvent({event:'room_created',kind:'controller',template:'room',protocol:'controller-1',template_version:1,prompt_version:1,short_name:`room-test-11-${scene}`,project_dir:dir,record_dir:records,participants:[],settings:{guards:{discussion_turn_ms:600000,sheet_turn_ms:3600000,implement_turn_ms:7200000,verify_turn_ms:3600000,rework_limit:2,token_budget:600000,ask_limit:30},rebuild_max_chars:60000,required_sheet_sections:[]},plugin_version:'0.11.0'},id,1,new Date(Date.now()-3600000).toISOString()));
  room.append({event:'rules_changed',rules,changes:['默认规则表']});
  room.append({event:'controller_bound',agent_id:`fixture-controller-${scene}`,provider:'claude',source:'existing',workspace_id:`fixture-workspace-${scene}`,system_prompt:false});
  room.append({event:'controller_turn',agent_id:`fixture-controller-${scene}`,turn_id:'ui-turn',host_text:'按任务单派两条线。完成后交结果给我。',reply_text:'按规则表派出，结果核对后逐条回报。'});
  const count=scene==='overview'?3:scene==='pending'?0:2;
  for(let n=1;n<=count;n++){
    const line=`L${n}`,copy=path.join(ROOT,'work','ui-11',`${scene}-copy-${n}`);fs.mkdirSync(copy,{recursive:true});
    const brief=path.join(dir,`${line}.md`);fs.writeFileSync(brief,'只改副本里的测试文件。');
    const config=rules.tiers[n===2?0:1];
    room.append({event:'line_created',line_id:line,n,title:n===1?'提醒批次 8':n===2?'手机端 P4-2':'批次 7 · 终验',workdir:copy,tier:config.name});
    const rounds=scene==='rework'&&n===1?2:1;
    for(let r=1;r<=rounds;r++){
      room.append({event:'round_planned',line_id:line,round:r,role:n===3?'review':'implementation',config,requested_tier:config.name,note:'按任务单继续',brief,text:'截图用任务包',create_key:`fixture-${scene}-${line}-${r}`,message_id:`fixture-msg-${scene}-${line}-${r}`,main_digest:null,new_session:true});
      room.append({event:'round_started',line_id:line,round:r,agent_id:`fixture-${scene}-${line}-${r}`,epoch:'fixture-closed-history'});
      room.append({event:'round_sent',line_id:line,round:r});
      if(scene==='overview'&&n<3){room.append({event:'round_activity',line_id:line,round:r,action:n===1?'跑测试（第 3 次）':'改 ReminderWorker.kt',observed_at:new Date().toISOString()});continue;}
      const file=path.join(copy,'DELIVERY.md');fs.writeFileSync(file,'## 回报\n已补测试。\n自检退出码: 0\n');
      room.append({event:'round_checked',line_id:line,round:r,checks:['结果文件存在且更新','末行格式正确','回合正常结束','主工作区未改'].map((name,i)=>({name,status:i===3?'unverified':n===2&&scene==='result'&&i===1?'failed':'passed',detail:i===3?'截图副本不是 git 仓库':''})),verdict:'自检退出码: 0',result_path:file,report:'已補测试；文件末行有自检退出码。',elapsed_ms:18*60000});
    }
    if(scene==='interrupted'&&n===1)room.append({event:'round_interrupted',line_id:line,round:rounds,action:'写提醒测试',elapsed_ms:23*60000});
    else if(scene==='residual'&&n===1){room.append({event:'stop_requested',line_id:line,round:rounds});room.append({event:'processes_found',line_id:line,round:rounds,processes:[{pid:10101,created_at:'2026-10-03T00:00:00Z',command_hash:'fixture-only',summary:'截图样本 · 标记命令仍在跑',elapsed_ms:84000}]});}
    else if(scene==='overview'&&n===3)room.append({event:'line_done',line_id:line});
    else if(!(scene==='overview'&&n<3)){const notice=`${line}-result`;room.append({event:'notice_queued',notice_id:notice,message_id:`fixture-${notice}`,line_id:line,round:rounds,kind:'result',text:`${line} 结果：机械核对 3/4；主工作区状态未核对。`});if(scene==='rework'){room.append({event:'notice_delivered',notice_id:notice,agent_id:`fixture-controller-${scene}`});}}
  }
  if(scene==='pending')room.append({event:'dispatch_pending',pending_id:'ui-pending',input:{title:'高风险：迁移历史数据',tier:'高风险',workdir:path.join(ROOT,'work','ui-11','pending-copy'),brief:path.join(dir,'L1.md')},config:rules.tiers[3]});
  if(scene==='overview')room.append({event:'room_closed',outcome:'finished'});
  const issues=validateEvents(room.events);if(issues.length)throw Error(scene+JSON.stringify(issues));
  ids.push({id,name:room.state.shortName,recordDir:records,fixture:true});
}
fs.writeFileSync(path.join(ROOT,'evidence','ui-11-rooms.json'),JSON.stringify(ids,null,2));console.log('Seeded six inert controller records; no sessions');
