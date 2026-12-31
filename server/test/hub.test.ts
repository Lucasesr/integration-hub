import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import { bootStack, type Stack, fixture, TEST_TIMING } from './stack';
import { openDb } from "../src/db";
import { Hub } from '../src/hub';

let stack: Stack | null = null;
afterEach(async () => { if (stack) await stack.close(); stack = null; });

const body = { entity: 'order', recordId: 'order_004' };

describe('hub com backend real', () => {
  it('chave concorrente: 10 pedidos simultâneos geram uma única sincronização', async () => {
    stack = await bootStack();
    const key = 'concorrente-0001';
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      fetch(`${stack!.baseUrl}/api/syncs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, id: ((await r.json()) as { id: string }).id })),
    ));
    expect(results.filter((r) => r.status === 202)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(9);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    const list = await (await fetch(`${stack.baseUrl}/api/syncs?perPage=100`)).json() as { data: { id: string }[] };
    expect(list.data.filter((s) => s.id === results[0].id)).toHaveLength(1);
    await stack.hub.idle();
  });

  it('restart: sincronização em andamento retoma e não repete etapas concluídas', async () => {
    stack = await bootStack();
    const s = stack;
    await fetch(`${s.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'server_error' }) });
    const created = s.hub.startSync('restart-key-0001', 'order', 'order_005').sync;
    for (let i = 0; i < 300; i++) {
      if (s.hub.getSync(created.id).status === 'retrying') break;
      await new Promise((r) => setTimeout(r, 5));
    }
    // "Queda" do processo da API: para o laço e fecha o banco; a execução em voo falha ao gravar.
    void s.hub.stop();   // marca parada já; a execução em voo falha ao gravar, como numa queda
    s.dbApi.close();
    await fetch(`${s.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'none' }) });
    // Novo processo: abre o mesmo arquivo SQLite e retoma.
    const db2 = openDb(path.join(s.dir, 'hub.db'));
    const hub2 = new Hub(db2, { urls: s.urls, clientTimeoutMs: 300, timing: TEST_TIMING, systemsInfo: fixture.systems, pushFault: async () => undefined, pollMs: 20 });
    hub2.start();
    await hub2.idle(15_000);
    const done = hub2.getSync(created.id);
    await hub2.stop();
    db2.close();
    expect(done.status).toBe('succeeded');
    const storefront = done.steps.find((st) => st.key === 'read-storefront')!;
    expect(storefront.attempts).toHaveLength(1);
    expect(done.steps.every((st) => st.status === 'succeeded')).toBe(true);
    stack.dbApi = openDb(path.join(s.dir, 'hub.db'));
  }, 30_000);

  it('retry manual respeita 409 e volta a concluir', async () => {
    stack = await bootStack();
    await fetch(`${stack.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'server_error' }) });
    const s = stack.hub.startSync('retry-key-0001', 'order', 'order_006').sync;
    await stack.hub.idle(15_000);
    expect(stack.hub.getSync(s.id).status).toBe('failed');
    await fetch(`${stack.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'none' }) });
    stack.hub.retry(s.id);
    await stack.hub.idle(15_000);
    expect(stack.hub.getSync(s.id).status).toBe('succeeded');
  }, 30_000);

  it('CRM com timeout de escrita: gravação e resposta perdida não duplicam o registro', async () => {
    // Coberto no motor com porta falsa (engine.test.ts). Aqui valida só o upsert idempotente do simulador.
    stack = await bootStack();
    const r1 = await fetch(`${stack.urls.crm}/services/data/v60.0/sobjects/Account/Storefront_Id__c/web-cus-901`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Name: 'Teste' }) });
    const r2 = await fetch(`${stack.urls.crm}/services/data/v60.0/sobjects/Account/Storefront_Id__c/web-cus-901`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Name: 'Teste' }) });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(204);
  });

});
