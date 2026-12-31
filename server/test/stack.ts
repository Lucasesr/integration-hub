// Sobe o backend real (4 simuladores + API) em portas efêmeras, com timings curtos.
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Hub } from '../src/hub';
import { buildApi } from '../src/http';
import { openDb, SqliteKv } from '../src/db';
import { carrierApp, crmApp, erpApp, storefrontApp } from '../src/sims';
import { seedRemotes, type Fixture, type FaultMode, type SystemId } from '../../shared/index';
import type { ApiLike, ApiResponse } from '../../test/contract/suite';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_PATH = path.resolve(here, '../../contracts/fixtures/integration-hub.json');
export const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Fixture;
export const TEST_TIMING = { maxAttempts: 4, baseBackoffMs: 20, maxBackoffMs: 80 };

export interface Stack {
  dir: string;
  baseUrl: string;
  urls: Record<SystemId, string>;
  hub: Hub;
  dbApi: ReturnType<typeof openDb>;
  kvs: Record<SystemId, SqliteKv>;
  sims: Record<SystemId, FastifyInstance>;
  close(): Promise<void>;
  reopen(): Promise<Hub>;
}

export function tempDir(): string {
  const root = path.resolve(here, '../../.data-test');
  mkdirSync(root, { recursive: true });
  return mkdtempSync(path.join(root, 'run-'));
}

async function listen(app: FastifyInstance): Promise<string> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

export async function bootStack(dir = tempDir()): Promise<Stack> {
  const kvs: Record<SystemId, SqliteKv> = {
    storefront: new SqliteKv(openDb(path.join(dir, 'storefront.db'))),
    crm: new SqliteKv(openDb(path.join(dir, 'crm.db'))),
    erp: new SqliteKv(openDb(path.join(dir, 'erp.db'))),
    carrier: new SqliteKv(openDb(path.join(dir, 'carrier.db'))),
  };
  const NULL = { get: () => undefined, set: () => undefined };
  for (const s of ['storefront', 'crm', 'erp', 'carrier'] as SystemId[]) {
    seedRemotes(fixture, (sys) => (sys === s ? kvs[s] : NULL));
  }
  const sims = {
    storefront: storefrontApp(kvs.storefront),
    crm: crmApp(kvs.crm),
    erp: erpApp(kvs.erp),
    carrier: carrierApp(kvs.carrier),
  } as Record<SystemId, FastifyInstance>;
  const urls = {} as Record<SystemId, string>;
  for (const s of Object.keys(sims) as SystemId[]) urls[s] = await listen(sims[s]);

  const pushFault = async (system: SystemId, mode: FaultMode) => {
    const r = await fetch(`${urls[system]}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    if (!r.ok) throw new Error('fault push');
  };
  const dbApi = openDb(path.join(dir, 'hub.db'));
  const hub = new Hub(dbApi, {
    urls,
    clientTimeoutMs: 300,
    timing: TEST_TIMING,
    systemsInfo: fixture.systems,
    seedFixture: fixture,
    pushFault,
    pollMs: 20,
  });
  const api = buildApi(hub, '*');
  const baseUrl = await listen(api);
  hub.start();
  return {
    dir,
    baseUrl,
    urls,
    hub,
    dbApi,
    kvs,
    sims,
    async close() {
      await hub.stop();
      await api.close();
      for (const s of Object.values(sims)) await s.close();
      try { dbApi.close(); } catch { /* já fechado no teste de restart */ }
    },
    async reopen() {
      return new Hub(openDb(path.join(dir, 'hub.db')), { urls, clientTimeoutMs: 300, timing: TEST_TIMING, systemsInfo: fixture.systems, pushFault, pollMs: 20 });
    },
  };
}

/** Adaptador HTTP para a suíte de contrato. */
export function httpApi(baseUrl: string, hub: Hub): ApiLike {
  return {
    async request(method, p, opts = {}): Promise<ApiResponse> {
      const res = await fetch(baseUrl + p, {
        method,
        headers: { ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers ?? {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const text = await res.text();
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => { headers[k] = v; });
      return { status: res.status, body: text ? JSON.parse(text) : null, headers };
    },
    async reset() {},
    async settle() { await hub.idle(); },
  };
}
