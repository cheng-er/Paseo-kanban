/** Product and wire versions; shared by server, frontend and local CLI. */
export const PLUGIN_VERSION = '0.19.0';
export const CONTRACT_VERSION = 12;
export function assertContractVersion(version:unknown):void {
 if(version!==CONTRACT_VERSION)throw Error('RPC 契约不兼容：服务端 '+CONTRACT_VERSION+'，客户端 '+(version??'旧版')+'；请升级 room-line CLI 或刷新 Paseo 前端');
}
