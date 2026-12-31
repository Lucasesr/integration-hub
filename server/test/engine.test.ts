import { describe, it, expect } from 'vitest';
import { MemoryKv } from '../src/db';
import { newSteps, prepareRetry, remote, runSync, type CallResult, type EnginePorts, type Sync } from '../../shared/index';
import { backoffDelay, PRODUCTION_TIMING } from '../../shared/policy';

const TIMING = { maxAttempts: 4, baseBackoffMs: 1, maxBackoffMs: 2 };

function mkSync(entity: 'order' | 'customer' = 'order'): Sync {
  return { id: 'syn_t', entity, recordId: 'order_x', status: 'queued', createdAt: '2026-12-24T00:00:00Z', finishedAt: null, steps: newSteps(entity) };
}

function ports(call: (key: string, n: number) => Promise<any>, sleeps: number[] = []): EnginePorts {
  let t = 0;
  return {
    prepare: () => 'req',
    call: (_s, step, n) => call(step.key, n) as Promise<CallResult>,
    onSucceeded: () => {},
    persist: () => {},
    now: () => (t += 5),
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
  };
}

describe('motor de sincronização', () => {
  it('conclui todas as etapas na ordem canônica', async () => {
    const order: string[] = [];
    const sync = mkSync();
    await runSync(sync, ports(async (k) => { order.push(k); return { ok: true, id: 'X' }; }), TIMING);
    expect(sync.status).toBe('succeeded');
    expect(order).toEqual(['read-storefront', 'upsert-crm-order', 'create-erp-order', 'request-shipment']);
    expect(sync.steps.every((s) => s.attempts.length === 1)).toBe(true);
  });

  it('duplicata após timeout: escrita gravada antes do timeout não cria segundo pedido', async () => {
    const kv = new MemoryKv();
    const po = 'web-ord-110';
    let attemptsOnErp = 0;
    const call = async (key: string): Promise<CallResult> => {
      if (key === 'create-erp-order') {
        attemptsOnErp++;
        // Busca antes de criar (como o conector real): se já existe, reaproveita.
        const found = remote.erpSalesOrdersFor(kv, po)[0];
        if (found) return { ok: true, id: found, status: 200, body: '{}', request: '' };
        const id = remote.erpCreateSalesOrder(kv, po, po);   // gravou...
        if (attemptsOnErp === 1) return { ok: false, outcome: 'timeout', httpStatus: null, error: 'Tempo esgotado', request: '' }; // ...mas a resposta se perdeu
        return { ok: true, id, status: 201, body: '{}', request: '' };
      }
      return { ok: true, id: 'ok', status: 200, body: '{}', request: '' };
    };
    const sync = mkSync();
    await runSync(sync, ports(call), TIMING);
    expect(sync.status).toBe('succeeded');
    const erp = sync.steps.find((s) => s.key === 'create-erp-order')!;
    expect(erp.attempts.map((a) => a.outcome)).toEqual(['timeout', 'success']);
    expect(remote.erpSalesOrdersFor(kv, po)).toHaveLength(1);
    expect(attemptsOnErp).toBe(2);
  });

  it('retoma sem repetir etapas concluídas', async () => {
    const calls: string[] = [];
    let fail = true;
    const call = async (key: string): Promise<CallResult> => {
      calls.push(key);
      if (key === 'create-erp-order' && fail) return { ok: false, outcome: 'server_error', httpStatus: 503, error: 'x', request: '' };
      return { ok: true, id: 'id', status: 200, body: '{}', request: '' };
    };
    const sync = mkSync();
    await runSync(sync, ports(call), { ...TIMING, maxAttempts: 2 });
    expect(sync.status).toBe('failed');
    fail = false;
    prepareRetry(sync);
    await runSync(sync, ports(call), { ...TIMING, maxAttempts: 2 });
    expect(sync.status).toBe('succeeded');
    expect(calls.filter((k) => k === 'read-storefront')).toHaveLength(1);
    expect(calls.filter((k) => k === 'upsert-crm-order')).toHaveLength(1);
  });

  it('orçamento: no máximo 4 tentativas por execução; retry abre novo orçamento e mantém a numeração', async () => {
    let n = 0;
    const sync = mkSync();
    await runSync(sync, ports(async (k) => (k === 'create-erp-order' ? (n++, { ok: false, outcome: 'server_error', httpStatus: 503, error: 'x' }) : { ok: true, id: 'i' })), TIMING);
    expect(n).toBe(4);
    expect(sync.status).toBe('failed');
    expect(sync.steps.find((s) => s.key === 'create-erp-order')!.attempts.map((a) => a.number)).toEqual([1, 2, 3, 4]);
    prepareRetry(sync);
    await runSync(sync, ports(async () => ({ ok: true, id: 'i' })), TIMING);
    const erp = sync.steps.find((s) => s.key === 'create-erp-order')!;
    expect(erp.attempts.map((a) => a.number)).toEqual([1, 2, 3, 4, 5]);
    expect(erp.attempts.length).toBe(5);
  });

  it('rejected falha de imediato, sem nova tentativa', async () => {
    let n = 0;
    const sync = mkSync();
    await runSync(sync, ports(async (k) => (k === 'upsert-crm-order' ? (n++, { ok: false, outcome: 'rejected', httpStatus: 400, error: 'inválido' }) : { ok: true, id: 'i' })), TIMING);
    expect(n).toBe(1);
    expect(sync.status).toBe('failed');
  });

  it('respeita Retry-After e aplica backoff exponencial com jitter limitado', async () => {
    const sleeps: number[] = [];
    let n = 0;
    const sync = mkSync();
    await runSync(sync, ports(async (k) => (k === 'read-storefront' && n++ < 1 ? { ok: false, outcome: 'rate_limit', httpStatus: 429, error: 'x', retryAfterMs: 3000 } : { ok: true, id: 'i' }), sleeps), TIMING);
    expect(sleeps).toEqual([3000]);
    // Jitter "igual": entre metade e o valor cheio do backoff.
    const d1 = backoffDelay(PRODUCTION_TIMING, 1, 0, undefined);
    const d3 = backoffDelay(PRODUCTION_TIMING, 3, 0.999, undefined);
    expect(d1).toBeGreaterThanOrEqual(250);
    expect(d1).toBeLessThanOrEqual(500);
    expect(d3).toBeLessThanOrEqual(2000);
    expect(d3).toBeGreaterThanOrEqual(1000);
  });
});
