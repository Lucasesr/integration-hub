// Testes da revisão do coordenador. Cada um reproduz um defeito antes da correção.
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import { bootStack, fixture, TEST_TIMING, type Stack } from './stack';
import { openDb } from '../src/db';
import { Hub } from '../src/hub';
import { Connectors } from '../src/connectors';
import { runSync, newSteps, parseRetryAfter, backoffDelay, PRODUCTION_TIMING, type Sync, type RecordItem } from '../../shared/index';

const SF = 'http://127.0.0.1';
let stack: Stack | null = null;
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  if (stack) await stack.close();
  stack = null;
  while (closers.length) await closers.pop()!();
});

/** Servidor HTTP mínimo com resposta fixa. */
function fixed(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    closers.push(() => new Promise<void>((r) => server.close(() => r())));
    resolve(`${SF}:${(server.address() as { port: number }).port}`);
  }));
}

/**
 * Proxy transparente para um simulador. Opções:
 * delayMs: atraso em toda requisição (abre janela de corrida);
 * hangFirstWriteMs: a primeira escrita é gravada e a resposta só chega depois (timeout após commit).
 */
function proxy(target: string, opt: { delayMs?: number; hangFirstWriteMs?: number }): Promise<string> {
  let writes = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'connection', 'content-length'].includes(k)) headers[k] = v;
    const r = await fetch(target + req.url, { method: req.method, headers, body: body.length ? body : undefined });
    const text = Buffer.from(await r.arrayBuffer());
    const isWrite = req.method === 'POST' || req.method === 'PATCH';
    if (isWrite) writes++;
    const wait = (opt.delayMs ?? 0) + (isWrite && writes === 1 ? (opt.hangFirstWriteMs ?? 0) : 0);
    await new Promise((r2) => setTimeout(r2, wait));
    const out: Record<string, string> = {};
    for (const h of ['content-type', 'x-csrf-token', 'retry-after']) { const v = r.headers.get(h); if (v) out[h] = v; }
    res.writeHead(r.status, out);
    res.end(text);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    closers.push(() => new Promise<void>((r) => server.close(() => r())));
    resolve(`${SF}:${(server.address() as { port: number }).port}`);
  }));
}

function hubWith(s: Stack, urls: Record<string, string>, name: string): Hub & { hubDb: ReturnType<typeof openDb> } {
  const db = openDb(path.join(s.dir, `${name}.db`));
  closers.push(async () => { try { db.close(); } catch { /* já fechado */ } });
  const hub = new Hub(db, {
    urls: urls as never,
    clientTimeoutMs: 300,
    timing: TEST_TIMING,
    systemsInfo: fixture.systems,
    seedFixture: fixture,
    pushFault: async () => undefined,
    pollMs: 20,
  });
  hub.start();
  closers.push(async () => hub.stop());
  return Object.assign(hub, { hubDb: db });
}

const salesOrdersFor = async (erpUrl: string, po: string): Promise<number> => {
  const f = encodeURIComponent(`PurchaseOrderByCustomer eq '${po}'`);
  const r = await fetch(`${erpUrl}/sap/opu/odata/sap/API_SALES_ORDER_SRV/A_SalesOrder?$filter=${f}`);
  return ((await r.json()) as { d: { results: unknown[] } }).d.results.length;
};

// 1. Exceção inesperada no motor não pode girar para sempre: consome orçamento e falha.
describe('1. motor não gira em exceção', () => {
  it('exceção em call consome o orçamento e termina em failed', async () => {
    const sync: Sync = { id: 'syn_x', entity: 'order', recordId: 'r', status: 'queued', createdAt: '2026-12-24T00:00:00Z', finishedAt: null, steps: newSteps('order') };
    const ports = {
      prepare: () => 'req',
      call: async () => { throw new Error('boom'); },
      onSucceeded: () => undefined,
      persist: () => undefined,
      now: () => Date.now(),
      sleep: async () => undefined,
      random: () => 0.5,
    };
    await runSync(sync, ports, { maxAttempts: 4, baseBackoffMs: 1, maxBackoffMs: 2 });
    expect(sync.status).toBe('failed');
    expect(sync.steps[0].attempts).toHaveLength(4);
  });
});

// 1b. Corpo 2xx ilegível vira tentativa registrada e retentável.
describe('1b. resposta 2xx malformada', () => {
  it('JSON inválido em 200 é server_error registrado, não exceção', async () => {
    const url = await fixed((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('<<não é json>>'); });
    const c = new Connectors({ storefront: url, crm: url, erp: url, carrier: url }, 300);
    const record: RecordItem = { id: 'customer_001', entity: 'customer', label: 'X', updatedAt: '', externalIds: { storefront: 'web-cus-101', crm: null, erp: null, carrier: null } };
    const r = await c.read(record);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome).toBe('server_error');
  });
});

// 2. Retry-After: segundos e data HTTP, limitado; inválido cai no backoff.
describe('2. Retry-After', () => {
  it('aceita segundos, aceita data HTTP, limita e rejeita lixo', () => {
    expect(parseRetryAfter('3', 0)).toBe(3000);
    const soon = new Date(Date.now() + 5000).toUTCString();
    const fromDate = parseRetryAfter(soon, Date.now());
    expect(fromDate).toBeGreaterThan(3000);
    expect(fromDate).toBeLessThanOrEqual(6000);
    expect(parseRetryAfter('999999', 0)).toBe(60_000);
    expect(parseRetryAfter('abc', 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
    expect(backoffDelay(PRODUCTION_TIMING, 1, 0.5, undefined)).toBeGreaterThan(0);
  });
});

// 5. Duas sincronizações do mesmo registro, chaves diferentes: nunca duplicam o pedido no ERP.
describe('5. serialização por registro', () => {
  it('duas chaves para o mesmo pedido geram um único pedido de venda, mesmo com atraso', async () => {
    stack = await bootStack();
    const erpSlow = await proxy(stack.urls.erp, { delayMs: 120 });
    const hub = hubWith(stack, { ...stack.urls, erp: erpSlow }, 'serial');
    const a = hub.startSync('serial-key-aaaa', 'order', 'order_010');
    const b = hub.startSync('serial-key-bbbb', 'order', 'order_010');
    await hub.idle(20_000);
    const win = (id: string) => {
      const sy = hub.getSync(id);
      const starts = sy.steps.flatMap((x) => x.attempts.map((t) => Date.parse(t.startedAt)));
      return { start: Math.min(...starts), end: Date.parse(sy.finishedAt!) };
    };
    const wa = win(a.sync.id), wb = win(b.sync.id);
    // Com o bloqueio por registro, uma execução só começa depois que a outra termina.
    expect(wb.start >= wa.end || wa.start >= wb.end).toBe(true);
    expect(hub.getSync(a.sync.id).status).toBe('succeeded');
    expect(hub.getSync(b.sync.id).status).toBe('succeeded');
    expect(await salesOrdersFor(stack.urls.erp, 'web-ord-110')).toBe(1);
  }, 30_000);
});

// 6. Campo de pedido no CRM segue o fixture: Storefront_Id__c, SELECT Id, AccountId.
describe('6. campos do CRM', () => {
  it('consulta de pedido usa Storefront_Id__c como no fixture', async () => {
    stack = await bootStack();
    const q = "SELECT Id, AccountId FROM Order WHERE Storefront_Id__c = 'web-ord-101' LIMIT 1";
    const r = await fetch(`${stack.urls.crm}/services/data/v60.0/query?q=${encodeURIComponent(q)}`);
    expect(r.status).toBe(200);
  });
});

// 4. Upsert: CRM sempre atualiza pelo external id (dados alterados chegam).
describe('4. upsert atualiza dados alterados', () => {
  it('nome alterado do registro chega ao CRM', async () => {
    stack = await bootStack();
    stack.dbApi.prepare("UPDATE records SET label = 'Mercado Boa Praça Filial' WHERE id = 'customer_001'").run();
    const s = stack.hub.startSync('upsert-key-0001', 'customer', 'customer_001').sync;
    await stack.hub.idle(15_000);
    expect(stack.hub.getSync(s.id).status).toBe('succeeded');
    const q = "SELECT Id, Name FROM Account WHERE Storefront_Id__c = 'web-cus-101' LIMIT 1";
    const body = await (await fetch(`${stack.urls.crm}/services/data/v60.0/query?q=${encodeURIComponent(q)}`)).json() as { records: { Name: string }[] };
    expect(body.records[0].Name).toBe('Mercado Boa Praça Filial');
  }, 20_000);
});

// 3. Cliente homônimo: a chave do parceiro no ERP é o id da loja, não o nome.
describe('3. ERP chaveado pelo id da loja', () => {
  it('dois clientes com o mesmo nome viram dois parceiros', async () => {
    stack = await bootStack();
    stack.kvs.storefront.set('storefront:customer', 'web-cus-900', { id: 'web-cus-900', name: 'Homônimo Ltda' });
    stack.kvs.storefront.set('storefront:customer', 'web-cus-901', { id: 'web-cus-901', name: 'Homônimo Ltda' });
    stack.dbApi.prepare("INSERT INTO records (id, entity, label, updated_at, external_ids) VALUES ('customer_900', 'customer', 'Homônimo Ltda', '2026-12-24T00:00:00Z', '{\"storefront\":\"web-cus-900\",\"crm\":null,\"erp\":null,\"carrier\":null}')").run();
    stack.dbApi.prepare("INSERT INTO records (id, entity, label, updated_at, external_ids) VALUES ('customer_901', 'customer', 'Homônimo Ltda', '2026-12-24T00:00:00Z', '{\"storefront\":\"web-cus-901\",\"crm\":null,\"erp\":null,\"carrier\":null}')").run();
    const a = stack.hub.startSync('homonimo-key-0001', 'customer', 'customer_900').sync;
    const b = stack.hub.startSync('homonimo-key-0002', 'customer', 'customer_901').sync;
    await stack.hub.idle(15_000);
    const erpOf = (id: string) => (stack!.dbApi.prepare('SELECT external_ids FROM records WHERE id = ?').get(id) as { external_ids: string });
    const idA = (JSON.parse(erpOf('customer_900').external_ids) as { erp: string }).erp;
    const idB = (JSON.parse(erpOf('customer_901').external_ids) as { erp: string }).erp;
    expect(idA).toBeTruthy();
    expect(idA).not.toBe(idB);
    void a; void b;
  }, 20_000);
});

// 7. O que realmente aconteceu: status real, resposta real e último erro da etapa falha.
describe('7. resposta e status reais', () => {
  it('criação no ERP registra 201 e a resposta OData', async () => {
    stack = await bootStack();
    stack.kvs.storefront.set('storefront:order', 'web-ord-900', { id: 'web-ord-900', name: 'PED-900' });
    stack.dbApi.prepare("INSERT INTO records (id, entity, label, updated_at, external_ids) VALUES ('order_900', 'order', 'PED-900 · Teste', '2026-12-24T00:00:00Z', '{\"storefront\":\"web-ord-900\",\"crm\":null,\"erp\":null,\"carrier\":null}')").run();
    const s = stack.hub.startSync('real-status-0001', 'order', 'order_900').sync;
    await stack.hub.idle(15_000);
    const step = stack.hub.getSync(s.id).steps.find((st) => st.key === 'create-erp-order')!;
    expect(step.attempts[0].httpStatus).toBe(201);
    expect(step.response).toContain('SalesOrder');
    expect(step.request).toContain('PurchaseOrderByCustomer');
  }, 20_000);

  it('etapa falha guarda a última resposta de erro', async () => {
    stack = await bootStack();
    await fetch(`${stack.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'server_error' }) });
    const s = stack.hub.startSync('real-error-0001', 'order', 'order_012').sync;
    await stack.hub.idle(15_000);
    const step = stack.hub.getSync(s.id).steps.find((st) => st.key === 'create-erp-order')!;
    expect(step.status).toBe('failed');
    expect(step.attempts[0].httpStatus).toBe(503);
    expect(step.response).toContain('Serviço indisponível');
    await fetch(`${stack.urls.erp}/__admin/fault`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'none' }) });
  }, 20_000);
});

// 8. Timeout depois do commit, com o caminho HTTP real: um pedido só após o retry.
describe('8. timeout após commit (HTTP)', () => {
  it('a POST gravada e sem resposta a tempo não duplica o pedido', async () => {
    stack = await bootStack();
    stack.kvs.storefront.set('storefront:order', 'web-ord-113', { id: 'web-ord-113', name: 'PED-113' });
    const erpHang = await proxy(stack.urls.erp, { hangFirstWriteMs: 1500 });
    const hub = hubWith(stack, { ...stack.urls, erp: erpHang }, 'hang');
    hub.hubDb.prepare("INSERT INTO records (id, entity, label, updated_at, external_ids) VALUES ('order_913', 'order', 'PED-113', '2026-12-24T00:00:00Z', '{\"storefront\":\"web-ord-113\",\"crm\":null,\"erp\":null,\"carrier\":null}')").run();
    const s = hub.startSync('hang-commit-0001', 'order', 'order_913').sync;
    await hub.idle(20_000);
    const done = hub.getSync(s.id);
    expect(done.status).toBe('succeeded');
    const erp = done.steps.find((st) => st.key === 'create-erp-order')!;
    expect(erp.attempts[0].outcome).toBe('timeout');
    expect(await salesOrdersFor(stack.urls.erp, 'web-ord-113')).toBe(1);
  }, 30_000);
});

// B. Falha do motor fora da chamada guardada (ex.: gravação falha sempre) não pode reiniciar em loop.
describe('B. falha do motor com limite', () => {
  it('persist sempre falha: no máximo ENGINE_FAILURE_LIMIT execuções, sem laço', async () => {
    stack = await bootStack();
    let calls = 0;
    const at: number[] = [];
    const db = openDb(path.join(stack.dir, 'loop.db'));
    const hub = new Hub(db, {
      urls: stack.urls, clientTimeoutMs: 300, timing: TEST_TIMING, systemsInfo: fixture.systems,
      seedFixture: fixture, pushFault: async () => undefined, pollMs: 20, engineBackoffMs: 40,
      beforePersist: () => { calls++; at.push(Date.now()); throw new Error('disco cheio'); },
    });
    closers.push(async () => { await hub.stop(); try { db.close(); } catch { /* já fechado */ } });
    hub.start();
    hub.startSync('loop-key-000001', 'order', 'order_010');
    await new Promise((r) => setTimeout(r, 3000));
    const after = calls;
    await new Promise((r) => setTimeout(r, 1000));
    expect(after).toBe(Hub.ENGINE_FAILURE_LIMIT);
    // Espera crescente de verdade entre as execuções, mesmo com o poll de 20 ms: 80, 160, 320, 640 ms.
    at.slice(1).forEach((t, i) => expect(t - at[i]).toBeGreaterThanOrEqual(40 * 2 ** (i + 1) - 5));
    expect(calls).toBe(after);   // parou de tentar
  }, 20_000);
});

// C. Reinício com duas sincronizações enfileiradas do mesmo registro.
describe('C. reinício com duas enfileiradas do mesmo registro', () => {
  it('as duas terminam, uma por vez, com um só pedido no ERP', async () => {
    stack = await bootStack();
    const erpSlow = await proxy(stack.urls.erp, { delayMs: 120 });
    const urls = { ...stack.urls, erp: erpSlow };
    const path1 = path.join(stack.dir, 'restart2.db');
    const db1 = openDb(path1);
    const h1 = new Hub(db1, { urls, clientTimeoutMs: 300, timing: TEST_TIMING, systemsInfo: fixture.systems, seedFixture: fixture, pushFault: async () => undefined, pollMs: 20 });
    const a = h1.startSync('restart-two-aaaa', 'order', 'order_011').sync;
    const b = h1.startSync('restart-two-bbbb', 'order', 'order_011').sync;
    await h1.stop();      // queda antes de qualquer execução
    db1.close();
    const db2 = openDb(path1);
    const h2 = new Hub(db2, { urls, clientTimeoutMs: 300, timing: TEST_TIMING, systemsInfo: fixture.systems, seedFixture: fixture, pushFault: async () => undefined, pollMs: 20 });
    closers.push(async () => { await h2.stop(); try { db2.close(); } catch { /* já fechado */ } });
    h2.start();
    await h2.idle(20_000);
    const win = (id: string) => {
      const sy = h2.getSync(id);
      const starts = sy.steps.flatMap((x) => x.attempts.map((t) => Date.parse(t.startedAt)));
      return { start: Math.min(...starts), end: Date.parse(sy.finishedAt!) };
    };
    const wa = win(a.id), wb = win(b.id);
    expect(wb.start >= wa.end || wa.start >= wb.end).toBe(true);
    expect(h2.getSync(a.id).status).toBe('succeeded');
    expect(h2.getSync(b.id).status).toBe('succeeded');
    expect(await salesOrdersFor(stack.urls.erp, 'web-ord-111')).toBe(1);
  }, 30_000);
});

describe('segurança', () => {
  const record = (id: string): RecordItem => ({ id: 'x', entity: 'customer', label: 'Teste', updatedAt: '', externalIds: { storefront: id } }) as RecordItem;
  it('aspas no identificador ficam dentro do literal OData e SOQL', async () => {
    const evil = "a' or BusinessPartner ne '";
    const seen: string[] = [];
    const url = await fixed((req, res) => { seen.push(decodeURIComponent(req.url!)); res.writeHead(503); res.end(); });
    const c = new Connectors({ storefront: url, crm: url, erp: url, carrier: url }, 500);
    const sent = [await c.erpBusinessPartner(record(evil)), await c.erpSalesOrder(record(evil)), await c.crmUpsert(record(evil), 'Account')];
    expect(seen[0]).toContain("BusinessPartnerIDByExtSystem eq 'a'' or BusinessPartner ne '''");
    expect(seen[1]).toContain("PurchaseOrderByCustomer eq 'a'' or BusinessPartner ne '''");
    expect(seen[2]).toContain("Storefront_Id__c = 'a\\' or BusinessPartner ne \\'' LIMIT 1");
    // O texto mostrado na interface é o mesmo que saiu.
    expect(sent[0].request).toBe(`GET ${seen[0]}`);
  });
  it('escrita vinda de outro site é recusada, mesmo sem corpo; a interface e clientes sem Origin passam', async () => {
    stack = await bootStack();
    const { buildApi } = await import('../src/http');
    const api = buildApi(stack.hub, 'http://127.0.0.1:4711');
    closers.push(async () => { await api.close(); });
    const retry = (origin?: string) => api.inject({ method: 'POST', url: '/api/syncs/nao-existe/retry', headers: origin ? { origin } : {} });
    const denied = await retry('https://outro.example');
    expect([denied.statusCode, denied.json().code]).toEqual([403, 'origin_not_allowed']);
    expect((await retry('http://127.0.0.1:4711')).statusCode).toBe(404);
    expect((await retry()).statusCode).toBe(404);
  });
  it('Idempotency-Key tem tamanho máximo', async () => {
    stack = await bootStack();
    const r = await fetch(`${stack.baseUrl}/api/syncs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'k'.repeat(256) }, body: JSON.stringify({ entity: 'order', recordId: 'order_004' }) });
    expect(r.status).toBe(422);
  });
});
