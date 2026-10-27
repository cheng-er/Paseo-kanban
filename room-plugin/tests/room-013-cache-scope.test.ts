import test from 'node:test';
import assert from 'node:assert/strict';
import {clientModule} from './helpers/hook-runtime.ts';
import * as core from '../shared/core/client-cache.ts';

test('T750 host/version identity remounts the actual scoped UI so old runtime anchors and drafts cannot follow a host switch',()=>{
 const scope=clientModule('client/cache-scope.tsx',{react:{createContext:()=>({Provider:'Provider'}),useContext(){},createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})},'../shared/core/client-cache.ts':core,'../shared/version.ts':{PLUGIN_VERSION:'test-version'}});
 const wrapped=scope.withCacheScope(()=>null),first=wrapped({host:{id:'first'}}),same=wrapped({host:{id:'first'}}),second=wrapped({host:{id:'second'}});
 assert.equal(first.children[0].props.key,same.children[0].props.key);
 assert.notEqual(first.children[0].props.key,second.children[0].props.key);
 assert.notEqual(first.props.value,second.props.value);
 assert.equal(first.props.value.hostId,'first');assert.equal(second.props.value.hostId,'second');
});
