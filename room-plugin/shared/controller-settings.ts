import {defineSettings} from '@getpaseo/plugin';
import {z} from 'zod';
import {DEFAULT_PROVIDER_POLICY,taskModelChoice,taskModelError} from './core/provider-policy.ts';
export const tierSchema=z.object({name:z.string().trim().min(1),purpose:z.string().trim().min(1),provider:z.string().min(1),model:z.string().min(1),thinking:z.string().nullable(),mode:z.string().nullable(),fast:z.boolean(),terminal:z.boolean(),approval:z.boolean(),independent:z.boolean()});
const policy=z.object({controller:z.boolean(),task:z.boolean(),controllerReason:z.string().max(100),taskReason:z.string().max(100),taskModels:z.array(z.string().min(1).max(300)).max(500).nullable().optional(),controllerModels:z.array(z.string().min(1).max(300)).max(500).nullable().optional()});
export const controllerSettings=defineSettings({id:'controllers',scope:'host',version:1,schema:z.object({recent:z.array(z.object({provider:z.string(),model:z.string().nullable(),thinking:z.string().nullable(),mode:z.string().nullable()})).max(6).default([]),providers:z.record(z.string(),policy).default(DEFAULT_PROVIDER_POLICY),tiers:z.array(tierSchema).optional()}).default({providers:DEFAULT_PROVIDER_POLICY,recent:[]}).superRefine((v,ctx)=>{
 if(v.providers.grok?.controller||v.providers.grok?.task)ctx.addIssue({code:'custom',message:'Grok 余额已停用，所有角色必须禁用'});
 const names=new Set<string>();
 for(const [i,t] of (v.tiers??[]).entries()){
  if(names.has(t.name))ctx.addIssue({code:'custom',path:['tiers',i,'name'],message:'档位名称不能为空或重复'});names.add(t.name);
  if(!taskModelChoice(t.provider,t.model,v.providers).enabled)ctx.addIssue({code:'custom',path:['tiers',i,'model'],message:taskModelError(t.model,t.name)});
 }
})});
