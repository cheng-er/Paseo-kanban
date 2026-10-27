import {useRpc as useNativeRpc} from '@getpaseo/plugin/client';
import type {PluginRpcContract} from '@getpaseo/plugin';
import type {ZodType,input as ZodInput,output as ZodOutput} from 'zod';
import {useCallback} from 'react';
import {CONTRACT_VERSION} from '../shared/version.ts';
export function useRpc<I extends ZodType,O extends ZodType>(contract:PluginRpcContract<I,O>):(input:ZodInput<I>)=>Promise<ZodOutput<O>> {
 const call=useNativeRpc(contract);
 return useCallback((input:ZodInput<I>)=>call({...input as object,contractVersion:CONTRACT_VERSION} as ZodInput<I>),[call]);
}
