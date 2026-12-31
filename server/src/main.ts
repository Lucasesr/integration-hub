// Ponto de entrada. ROLE escolhe o papel: api, storefront, crm, erp, carrier ou all (dev: tudo num processo).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { seedRemotes, type Fixture, type KvStore, type SystemId } from '../../shared/index';
import { config } from './config';
import { openDb, SqliteKv } from './db';
import { Hub } from './hub';
import { buildApi } from './http';
import { log } from './log';
import { carrierApp, crmApp, erpApp, storefrontApp } from './sims';

const role = process.env.ROLE ?? 'all';
const fixture = JSON.parse(readFileSync(config.fixturePath, 'utf8')) as Fixture;
const NULL_KV: KvStore = { get: () => undefined, set: () => undefined };
const portOf = (url: string) => Number(new URL(url).port);

const SIM_PORTS: Record<'storefront' | 'crm' | 'erp' | 'carrier', string> = {
  storefront: config.urls.storefront,
  crm: config.urls.crm,
  erp: config.urls.erp,
  carrier: config.urls.carrier,
};

async function startSim(name: 'storefront' | 'crm' | 'erp' | 'carrier'): Promise<void> {
  const kv = new SqliteKv(openDb(path.join(config.dataDir, `${name}.db`)));
  // Semeia só banco vazio: reiniciar o contêiner não apaga o que foi feito depois.
  if (!kv.get('meta', 'seeded')) {
    seedRemotes(fixture, (sys) => (sys === name ? kv : NULL_KV));
    kv.set('meta', 'seeded', true);
  }
  const build = { storefront: storefrontApp, crm: crmApp, erp: erpApp, carrier: carrierApp }[name];
  const app = build(kv);
  await app.listen({ host: config.host, port: portOf(SIM_PORTS[name]) });
  log('info', 'sim.listening', { system: name, port: portOf(SIM_PORTS[name]) });
}

async function startApi(): Promise<() => void> {
  const db = openDb(path.join(config.dataDir, 'hub.db'));
  const hub = new Hub(db, {
    urls: config.urls,
    clientTimeoutMs: 1200,
    systemsInfo: fixture.systems,
    seedFixture: fixture,
    pushFault: async (system: SystemId, mode) => {
      const res = await fetch(`${config.urls[system]}/__admin/fault`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) throw new Error(`fault push ${res.status}`);
    },
  });
  const app = buildApi(hub, config.corsOrigin);
  await app.listen({ host: config.host, port: config.apiPort });
  hub.start();
  log('info', 'api.listening', { port: config.apiPort });
  return async () => {
    await hub.stop();          // espera as execuções em andamento antes de fechar o banco
    await app.close();
    db.close();
  };
}

async function main(): Promise<void> {
  const roles = role === 'all' ? ['storefront', 'crm', 'erp', 'carrier', 'api'] : [role];
  const stops: Array<() => void | Promise<void>> = [];
  for (const r of roles) {
    if (r === 'api') stops.push(await startApi());
    else await startSim(r as 'storefront' | 'crm' | 'erp' | 'carrier');
  }
  let closing: Promise<void> | null = null;
  const shutdown = () => {
    closing ??= (async () => {
      for (const s of stops) await s();
      process.exit(0);
    })();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  log('error', 'startup.failed', { reason: (e as Error).name });
  process.exit(1);
});
