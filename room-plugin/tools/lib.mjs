import {CONTRACT_VERSION} from '../shared/version.ts';
// Shared by the command-line tools: a local daemon connection and the plugin RPCs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DaemonClient } from '../node_modules/@getpaseo/client/dist/daemon-client.js';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PASEO_HOME = process.env.PASEO_HOME || path.join(os.homedir(), '.paseo');
export const PLUGIN_ID = 'discussion-room';

export function daemonUrl() {
  const config = JSON.parse(fs.readFileSync(path.join(PASEO_HOME, 'config.json'), 'utf8'));
  return `ws://${config.daemon?.listen ?? '127.0.0.1:6767'}/ws`;
}

export async function connect(clientId = `discussion-room-cli-${process.pid}`) {
  const raw = new DaemonClient({ url: daemonUrl(), clientId, clientType: 'cli', reconnect: { enabled: false } });
  await raw.connect();
  return raw;
}

export function rpc(raw, method, input) {
  return raw.invokePluginRpc(PLUGIN_ID, method, {...input,contractVersion:CONTRACT_VERSION});
}

export const requestId = () => `cli-${randomUUID()}`;
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
