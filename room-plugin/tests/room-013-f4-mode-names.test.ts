import * as reworkSessionModule from '../shared/core/rework-session.ts';
import test from 'node:test';import assert from 'node:assert/strict';
import {modeDisplayName} from '../shared/core/mode-names.ts';

test('F4-mode the same mode reads the same name under every provider',()=>{
 assert.equal(modeDisplayName('claude','bypassPermissions','Bypass'),'跳过授权');
 assert.equal(modeDisplayName('devin','bypass','Bypass Permissions'),'跳过授权');
 assert.equal(modeDisplayName('claude','acceptEdits','Accept Edits'),modeDisplayName('devin','accept-edits','Code'));
 assert.equal(modeDisplayName('claude','plan','Plan'),modeDisplayName('devin','plan','Plan'));
 assert.equal(modeDisplayName('claude','plan','Plan'),'只规划');
});

test('F4-mode ids that mean different things per provider get their own names',()=>{
 assert.equal(modeDisplayName('claude','default','Always Ask'),'每次询问');
 assert.equal(modeDisplayName('claude','auto','Auto mode'),'自动判断');
 assert.equal(modeDisplayName('codex','auto','Default Permissions'),'默认权限');
 assert.equal(modeDisplayName('codex','full-access','Full Access'),'完全访问');
});

test('F4-mode unknown ids fall back to the host name, then the raw id',()=>{
 assert.equal(modeDisplayName('kimi','yolo','YOLO'),'YOLO');
 assert.equal(modeDisplayName('kimi','yolo',null),'yolo');
 assert.equal(modeDisplayName('kimi','yolo','  '),'yolo');
 assert.equal(modeDisplayName('claude',null,'Claude'),'Claude');
});

test('F4-mode the rework sheet shows the round config through the same cfgLine as the rules table',async()=>{
 const {clientModule}=await import('./helpers/hook-runtime.ts'),controller=await import('../shared/core/controller.ts'),policy=await import('../shared/core/provider-policy.ts');
 const jsx=(type:unknown,props:unknown)=>({type,props});
 const flatten=(tree:any)=>{const out:any[]=[];const walk=(n:any)=>{if(Array.isArray(n)){n.forEach(walk);return;}if(!n||typeof n!=='object')return;out.push(n);walk(n.props?.children);};walk(tree);return out;};
 const seen:any[]=[];const caps={entries:[]};
 const module:any=clientModule('client/round-choice.tsx',{'../shared/core/rework-session.ts':reworkSessionModule,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':{Text:'Text',View:'View'},'../shared/core/controller.ts':controller,'../shared/core/provider-policy.ts':policy,'./api.ts':{useModels:()=>({data:{models:[]}})},'./controller-api.ts':{useControllerOptions:()=>({data:{availability:policy.DEFAULT_PROVIDER_POLICY,capabilities:caps}})},'./ui.tsx':{Select:'Select',usePalette:()=>({small:{},t:{}})},'./cfg-sheet.tsx':{cfgLine:(...args:any[])=>{seen.push(args);return 'Haiku 5.5 · 思考 低 · 跳过授权';}}});
 const rules=controller.newControllerRules(),tier=controller.resolveTier(rules,'照做','implementation');
 const view:any={rules,lines:[{id:'L1',current:{requestedTier:'照做',role:'implementation'},rounds:[{requestedTier:'照做',role:'implementation'}]}]};
 const nodes=flatten(module.RoundChoice({view,lineId:'L1',tier:'',model:'',onTier(){},onModel(){}}));
 const line=nodes.find(n=>n.props?.testID==='round-choice-config');
 assert.equal(line.props.children,'这一轮：Haiku 5.5 · 思考 低 · 跳过授权');
 assert.equal(seen[0][1].mode,tier.mode);assert.equal(seen[0][2],caps);assert.equal(seen[0][3],tier.provider);
});
