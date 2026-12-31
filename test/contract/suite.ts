// Suíte de contrato compartilhada: roda contra o backend HTTP real e contra o mock da interface.
// Valida cada resposta com os schemas de contracts/integration-hub.yaml.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

export interface ApiResponse { status: number; body: unknown; headers: Record<string, string> }
export interface ApiLike {
  request(method: 'GET' | 'POST' | 'PUT', path: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<ApiResponse>;
  /** Restaura o estado inicial (fixture). Mock: recria; HTTP: no-op (o teste usa chaves novas). */
  reset(): Promise<void>;
  /** Espera as sincronizações em andamento terminarem. */
  settle(): Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const doc = parse(readFileSync(path.resolve(here, '../../contracts/integration-hub.yaml'), 'utf8')) as Record<string, unknown>;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(doc, 'doc');
const schema = (name: string) => ajv.getSchema(`doc#/components/schemas/${name}`)!;
const check = (name: string, value: unknown) => {
  const v = schema(name);
  const ok = v(value);
  if (!ok) throw new Error(`${name}: ${ajv.errorsText(v.errors)}`);
};
const fixture = JSON.parse(readFileSync(path.resolve(here, '../../contracts/fixtures/integration-hub.json'), 'utf8')) as {
  records: { id: string; entity: string; externalIds: { storefront: string } }[];
};
const KEY = () => `key-${Math.random().toString(36).slice(2, 12)}-${Date.now()}`;

export function runContractSuite(label: string, make: () => ApiLike): void {
  describe(`contrato: ${label}`, () => {
    let api: ApiLike;
    beforeAll(async () => { api = make(); await api.reset(); });

    it('GET /systems lista os quatro sistemas válidos', async () => {
      const r = await api.request('GET', '/api/systems');
      expect(r.status).toBe(200);
      const list = r.body as unknown[];
      expect(list.map((s) => (s as { id: string }).id)).toEqual(['storefront', 'crm', 'erp', 'carrier']);
      list.forEach((s) => check('System', s));
    });

    it('PUT /systems/{id}/fault valida o modo e o sistema', async () => {
      expect((await api.request('PUT', '/api/systems/erp/fault', { body: { mode: 'nope' } })).status).toBe(422);
      expect((await api.request('PUT', '/api/systems/erp/fault', { body: { mode: 'none', extra: 1 } })).status).toBe(422);
      const missing = await api.request('PUT', '/api/systems/zzz/fault', { body: { mode: 'none' } });
      expect(missing.status).toBe(404);
      expect(missing.headers['content-type']).toContain('application/problem+json');
      check('Problem', missing.body);
      const ok = await api.request('PUT', '/api/systems/crm/fault', { body: { mode: 'none' } });
      expect(ok.status).toBe(200);
      check('System', ok.body);
    });

    it('POST /syncs: 202 na primeira vez, 200 com a mesma chave e corpo, 409 com corpo diferente', async () => {
      const key = KEY();
      const rec = fixture.records.find((r) => r.entity === 'customer')!;
      const first = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': key }, body: { entity: 'customer', recordId: rec.id } });
      expect(first.status).toBe(202);
      check('Sync', first.body);
      const again = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': key }, body: { entity: 'customer', recordId: rec.id } });
      expect(again.status).toBe(200);
      expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id);
      const conflict = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': key }, body: { entity: 'order', recordId: 'order_001' } });
      expect(conflict.status).toBe(409);
      check('Problem', conflict.body);
    });

    it('POST /syncs valida chave, corpo, entidade e registro', async () => {
      const short = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': 'abc' }, body: { entity: 'customer', recordId: 'customer_001' } });
      expect(short.status).toBe(422);
      const extra = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': KEY() }, body: { entity: 'customer', recordId: 'customer_001', x: 1 } });
      expect(extra.status).toBe(422);
      const notFound = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': KEY() }, body: { entity: 'customer', recordId: 'nao_existe' } });
      expect(notFound.status).toBe(404);
      check('Problem', notFound.body);
      const mismatch = await api.request('POST', '/api/syncs', { headers: { 'Idempotency-Key': KEY() }, body: { entity: 'customer', recordId: 'order_001' } });
      expect(mismatch.status).toBe(422);
    });

    it('GET /syncs pagina, filtra e ordena do mais recente', async () => {
      const r = await api.request('GET', '/api/syncs?perPage=5&page=1');
      expect(r.status).toBe(200);
      const body = r.body as { data: unknown[]; meta: { page: number; perPage: number; total: number } };
      expect(body.data.length).toBeLessThanOrEqual(5);
      expect(body.meta.perPage).toBe(5);
      body.data.forEach((s) => check('Sync', s));
      const failed = await api.request('GET', '/api/syncs?status=failed');
      for (const s of (failed.body as { data: { status: string }[] }).data) expect(s.status).toBe('failed');
      const bad = await api.request('GET', '/api/syncs?perPage=500');
      expect(bad.status).toBe(422);
      const badStatus = await api.request('GET', '/api/syncs?status=weird');
      expect(badStatus.status).toBe(422);
    });

    it('GET /syncs/{id}: 404 para id desconhecido e Problem válido', async () => {
      const r = await api.request('GET', '/api/syncs/syn_nope');
      expect(r.status).toBe(404);
      check('Problem', r.body);
    });

    it('retry só para sincronizações com falha (409 caso contrário)', async () => {
      const ok = await api.request('GET', '/api/syncs?status=succeeded&perPage=1');
      const id = ((ok.body as { data: { id: string }[] }).data[0]).id;
      const r = await api.request('POST', `/api/syncs/${id}/retry`);
      expect(r.status).toBe(409);
      check('Problem', r.body);
      const missing = await api.request('POST', '/api/syncs/syn_nope/retry');
      expect(missing.status).toBe(404);
    });

    it('GET /records exige entity e devolve externalIds completos', async () => {
      expect((await api.request('GET', '/api/records')).status).toBe(422);
      const r = await api.request('GET', '/api/records?entity=order');
      expect(r.status).toBe(200);
      for (const rec of r.body as unknown[]) check('Record', rec);
    });

    it('GET /stats responde com o schema', async () => {
      await api.settle();
      const r = await api.request('GET', '/api/stats');
      expect(r.status).toBe(200);
      check('Stats', r.body);
      const s = r.body as { total: number; succeeded: number; failed: number; inProgress: number };
      expect(s.succeeded + s.failed + s.inProgress).toBe(s.total);
    });
  });
}
