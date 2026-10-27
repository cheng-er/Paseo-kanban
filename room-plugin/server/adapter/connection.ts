// The worker's own daemon connection. Built at plugin start from Paseo's config
// (read only), never borrowed from a handler context: that reference dies with the
// plugin process and hooks cannot be relied on after a cold start (F1-F3).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPaseoApi, type PaseoApi } from '@getpaseo/client';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import {instrumentHostRequests} from '../heartbeat-metrics.ts';

export const WORKER_CLIENT_ID = 'discussion-room-worker';

export function paseoHome(): string {
  return process.env.PASEO_HOME || path.join(os.homedir(), '.paseo');
}

export function readPaseoConfig(): { listen: string; pluginPath: string | null } {
  const raw = JSON.parse(fs.readFileSync(path.join(paseoHome(), 'config.json'), 'utf8')) as {
    daemon?: { listen?: string };
    plugins?: Record<string, { path?: string }>;
  };
  return {
    listen: raw.daemon?.listen || '127.0.0.1:6767',
    pluginPath: raw.plugins?.['discussion-room']?.path ?? null,
  };
}

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'closed';

export class WorkerConnection {
  readonly api: PaseoApi;
  readonly raw: DaemonClient;
  readonly url: string;
  private listeners = new Set<(status: ConnectionStatus) => void>();
  private current: ConnectionStatus = 'connecting';
  private unsubscribe: (() => void) | null = null;
  private readonly log: (line: string) => void;

  constructor(log: (line: string) => void) {
    this.log = log;
    this.url = `ws://${readPaseoConfig().listen}/ws`;
    // Same construction createPaseoClient uses internally; the raw client is kept
    // because cancel and idempotent creation are not on the high-level API.
    this.raw = new DaemonClient({
      url: this.url,
      clientId: WORKER_CLIENT_ID,
      clientType: 'cli',
      reconnect: { enabled: true, baseDelayMs: 1000, maxDelayMs: 15000 },
    });
    instrumentHostRequests(this.raw);
    this.api = createPaseoApi(this.raw);
    this.unsubscribe = this.raw.subscribeConnectionStatus((state: { status: string }) => {
      const next: ConnectionStatus = state.status === 'connected' ? 'connected' : state.status === 'disposed' ? 'closed'
        : state.status === 'connecting' || state.status === 'idle' ? 'connecting' : 'disconnected';
      if (next === this.current) return;
      this.current = next;
      this.log(`worker connection ${next}`);
      for (const listener of this.listeners) listener(next);
    });
  }

  get status(): ConnectionStatus { return this.current; }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    try {
      await this.raw.connect();
    } catch (error) {
      // Reconnect is enabled; the client keeps trying on its own.
      this.log(`worker connect failed, retrying: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async close(): Promise<void> {
    this.current = 'closed';
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.listeners.clear();
    await this.raw.close().catch(() => undefined);
  }
}
