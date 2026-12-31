import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Variáveis de ambiente com padrões para desenvolvimento local (todos em 127.0.0.1). */
export const config = {
  apiPort: Number(process.env.API_PORT ?? 4710),
  simPort: Number(process.env.SIM_PORT ?? 0),
  host: process.env.HOST ?? '127.0.0.1',   // nos contêineres: 0.0.0.0 (publicado só em 127.0.0.1 pelo compose)
  dataDir: process.env.DATA_DIR ?? path.resolve(here, '../.data'),
  fixturePath: process.env.FIXTURE_PATH ?? path.resolve(here, '../../contracts/fixtures/integration-hub.json'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://127.0.0.1:4711',
  urls: {
    storefront: process.env.STOREFRONT_URL ?? 'http://127.0.0.1:4712',
    crm: process.env.CRM_URL ?? 'http://127.0.0.1:4713',
    erp: process.env.ERP_URL ?? 'http://127.0.0.1:4714',
    carrier: process.env.CARRIER_URL ?? 'http://127.0.0.1:4715',
  },
} as const;
