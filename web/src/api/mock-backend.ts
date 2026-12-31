// Backend em memória que roda as mesmas regras do servidor (motor, política de retry, efeitos de falha,
// regras dos simuladores e estatísticas vêm de shared/). Só o tempo é diferente: `speed` encolhe as esperas.
import {
  computeStats,
  faultEffect,
  MemoryKv,
  newSteps,
  prepareRequest,
  prepareRetry,
  remote,
  runSync,
  seedRemotes,
  toPublicSync,
  type CallResult,
  type Entity,
  type EnginePorts,
  type Fixture,
  type FaultMode,
  type RecordItem,
  type Step,
  type Sync,
  type SystemId,
  type SystemInfo,
  type Timing,
} from '../../../shared/index';
import type { ApiResponse, Transport } from './types';

export interface MockOptions {
  /** 1 = tempos da demonstração; 0.01 = testes. */
  speed?: number;
  random?: () => number;
}

const BASE_TIMING: Timing = { maxAttempts: 4, baseBackoffMs: 700, maxBackoffMs: 4000 };
const LATENCY_MS: [number, number] = [220, 460];
const CLIENT_TIMEOUT_MS = 1200;
const RETRY_AFTER_MS = 2000;
const SYSTEM_IDS: SystemId[] = ['storefront', 'crm', 'erp', 'carrier'];
const STORAGE_KEY = 'portfolio:integration-hub:mock';
const ACTIVE = ['queued', 'running', 'retrying'];
const WRITE_STEPS = new Set(['upsert-crm', 'upsert-crm-order', 'upsert-erp', 'create-erp-order', 'request-shipment']);

export class MockBackend implements Transport {
  private speed: number;
  private random: () => number;
  private fixture: Fixture;
  private records: RecordItem[] = [];
  private syncs: Sync[] = [];
  private faults = new Map<SystemId, FaultMode>();
  private latencies = new Map<SystemId, number[]>();
  private kvs!: Record<SystemId, MemoryKv>;
  private seq = 24;
  private running = new Set<string>();
  private pending: Promise<unknown>[] = [];
  private idem = new Map<string, { hash: string; sync: Sync }>();

  constructor(fixture: Fixture, opts: MockOptions = {}) {
    this.fixture = fixture;
    this.speed = opts.speed ?? 1;
    this.random = opts.random ?? Math.random;
    if (!this.restore()) this.reset();
  }

  /** Estado da aba: sobrevive a recarregar a página (sessionStorage). Sem storage, fica só em memória. */
  private save(): void {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ records: this.records, syncs: this.syncs, faults: [...this.faults], seq: this.seq, idem: [...this.idem] }));
    } catch { /* storage indisponível: segue só em memória */ }
  }

  private restore(): boolean {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const d = JSON.parse(raw) as { records: RecordItem[]; syncs: Sync[]; faults: [SystemId, FaultMode][]; seq: number; idem: [string, { hash: string; sync: Sync }][] };
      this.records = d.records;
      this.syncs = d.syncs;
      this.faults = new Map(d.faults);
      this.seq = d.seq;
      this.idem = new Map(d.idem);
      this.latencies = new Map(SYSTEM_IDS.map((s) => [s, []]));
      this.kvs = { storefront: new MemoryKv(), crm: new MemoryKv(), erp: new MemoryKv(), carrier: new MemoryKv() };
      seedRemotes({ ...this.fixture, records: this.records }, (sys) => this.kvs[sys]);
      this.running.clear();
      // Sincronizações que estavam em andamento continuam (o motor retoma pela etapa atual).
      for (const sync of this.syncs) if (ACTIVE.includes(sync.status)) this.execute(sync);
      return true;
    } catch {
      return false;
    }
  }

  /** Volta ao estado inicial do fixture. */
  reset(): void {
    this.records = JSON.parse(JSON.stringify(this.fixture.records));
    this.syncs = JSON.parse(JSON.stringify(this.fixture.syncs));
    this.seq = 24;
    this.faults = new Map(SYSTEM_IDS.map((s) => [s, 'none' as FaultMode]));
    this.latencies = new Map(SYSTEM_IDS.map((s) => [s, []]));
    this.kvs = { storefront: new MemoryKv(), crm: new MemoryKv(), erp: new MemoryKv(), carrier: new MemoryKv() };
    for (const s of SYSTEM_IDS) seedRemotes(this.fixture, (sys) => (sys === s ? this.kvs[sys] : this.noKv()));
    this.running.clear();
    this.idem.clear();
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* sem storage */ }
  }

  private noKv() { return { get: () => undefined, set: () => undefined }; }

  private wait(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, Math.max(0, ms * this.speed)));
  }

  /** Espera as execuções em andamento (testes). */
  async settle(): Promise<void> {
    while (this.running.size > 0) await this.wait(20);
  }

  private timing(): Timing {
    return { ...BASE_TIMING, baseBackoffMs: BASE_TIMING.baseBackoffMs * this.speed, maxBackoffMs: BASE_TIMING.maxBackoffMs * this.speed };
  }

  private recordFor(sync: Sync): RecordItem {
    return this.records.find((r) => r.id === sync.recordId)!;
  }

  /** Mesmo efeito que os conectores do servidor: CRM e ERP são atualizados quando já existem. */
  private operate(step: Step, record: RecordItem): CallResult {
    const sf = record.externalIds.storefront ?? '';
    const kv = (s: SystemId) => this.kvs[s];
    const request = prepareRequest(step, record);
    const ok = (id: string, status: number, body: unknown = { id }): CallResult =>
      ({ ok: true, id, status, body: JSON.stringify(body), request });
    switch (step.key) {
      case 'read-storefront': {
        const row = kv('storefront').get(record.entity === 'customer' ? 'storefront:customer' : 'storefront:order', sf) as { id: string } | undefined;
        return row
          ? ok(row.id, 200, { id: row.id })
          : { ok: false, outcome: 'rejected', httpStatus: 404, error: 'não encontrado', body: JSON.stringify({ message: 'not found' }), request };
      }
      case 'upsert-crm': {
        const existed = remote.crmFindAccount(kv('crm'), sf) !== null;
        const r = remote.crmUpsertAccount(kv('crm'), sf, record.label);
        return ok(r.id, existed ? 204 : 201);
      }
      case 'upsert-crm-order': {
        const existed = (kv('crm').get('crm:order', sf) as unknown) !== undefined;
        const r = remote.crmUpsertOrder(kv('crm'), sf);
        return ok(r.id, existed ? 204 : 201);
      }
      case 'upsert-erp': {
        const found = remote.erpFindBusinessPartner(kv('erp'), sf);
        if (found) { remote.erpUpdateBusinessPartner(kv('erp'), sf, record.label); return ok(found.id, 204); }
        return ok(remote.erpCreateBusinessPartner(kv('erp'), record.label, sf), 201);
      }
      case 'create-erp-order': {
        const existing = remote.erpSalesOrdersFor(kv('erp'), sf)[0];
        if (existing) return ok(existing, 200);
        return ok(remote.erpCreateSalesOrder(kv('erp'), sf, sf), 201);
      }
      case 'request-shipment': {
        const found = remote.carrierFindShipment(kv('carrier'), sf);
        return found ? ok(found, 200) : ok(remote.carrierCreateShipment(kv('carrier'), sf), 201);
      }
      default: return { ok: false, outcome: 'rejected', httpStatus: null, error: 'etapa desconhecida', request };
    }
  }

  private async callStep(sync: Sync, step: Step): Promise<CallResult> {
    const record = this.recordFor(sync);
    const request = prepareRequest(step, record);
    const eff = faultEffect(this.faults.get(step.system) ?? 'none', WRITE_STEPS.has(step.key));
    const [lo, hi] = LATENCY_MS;
    await this.wait(lo + (hi - lo) * this.random());
    if (eff.kind === 'http' && eff.status === 429) {
      return { ok: false, outcome: 'rate_limit', httpStatus: 429, error: 'Limite de requisições', retryAfterMs: RETRY_AFTER_MS * this.speed, body: JSON.stringify({ message: 'rate limit' }), request };
    }
    if (eff.kind === 'http') return { ok: false, outcome: 'server_error', httpStatus: 503, error: 'Serviço indisponível', body: JSON.stringify({ message: 'unavailable' }), request };
    if (eff.kind === 'hang') {
      if (eff.commit) this.operate(step, record);   // gravou; a resposta não chega a tempo
      await this.wait(CLIENT_TIMEOUT_MS);
      return { ok: false, outcome: 'timeout', httpStatus: null, error: 'Tempo esgotado', request };
    }
    return this.operate(step, record);
  }

  private ports(): EnginePorts {
    return {
      prepare: (sync, step) => prepareRequest(step, this.recordFor(sync)),
      call: async (sync, step) => {
        const started = Date.now();
        const result = await this.callStep(sync, step);
        const lat = this.latencies.get(step.system)!;
        lat.push(Math.max(1, Math.round((Date.now() - started) / Math.max(this.speed, 0.0001))));
        if (lat.length > 20) lat.shift();
        return result;
      },
      onSucceeded: (sync, step, id) => {
        if (step.system === 'storefront') return;
        const rec = this.recordFor(sync);
        rec.externalIds[step.system] = id;
        rec.updatedAt = new Date().toISOString();
      },
      persist: () => this.save(),
      now: () => Date.now(),
      sleep: (ms) => this.wait(ms / this.speed),
      random: this.random,
    };
  }

  /** Uma execução por registro (mesma regra do servidor): sincronizações do mesmo registro esperam a vez. */
  private execute(_sync: Sync): void {
    this.pump();
  }

  private pump(): void {
    const busy = new Set([...this.running].map((id) => this.syncs.find((s) => s.id === id)?.recordId));
    for (const sync of this.syncs) {
      if (!ACTIVE.includes(sync.status) || this.running.has(sync.id) || busy.has(sync.recordId)) continue;
      busy.add(sync.recordId);
      this.running.add(sync.id);
      const p = runSync(sync, this.ports(), this.timing())
        .catch(() => undefined)
        .finally(() => { this.running.delete(sync.id); this.pump(); });
      this.pending.push(p);
    }
  }

  private problem(status: number, code: string, title: string, errors?: Record<string, string[]>): ApiResponse {
    return { status, headers: { 'content-type': 'application/problem+json' }, body: { type: `urn:integration-hub:${code}`, title, status, code, ...(errors ? { errors } : {}) } };
  }

  private ok(body: unknown, status = 200): ApiResponse {
    return { status, headers: { 'content-type': 'application/json' }, body };
  }

  private systemsInfo(): SystemInfo[] {
    return this.fixture.systems.map((info) => {
      const fault = this.faults.get(info.id) ?? 'none';
      const lat = this.latencies.get(info.id)!;
      const latencyMs = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : info.latencyMs;
      const health = fault === 'none' ? 'healthy' : fault === 'server_error' ? 'down' : 'degraded';
      return { ...info, fault, health, latencyMs };
    });
  }

  async request(method: 'GET' | 'POST' | 'PUT', path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiResponse> {
    const result = await this.route(method, path, opts);
    if (method !== 'GET') this.save();
    return result;
  }

  private async route(method: 'GET' | 'POST' | 'PUT', path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiResponse> {
    const url = new URL(path, 'http://mock.local');
    const p = url.pathname.replace(/^\/api/, '');
    const q = url.searchParams;
    const body = opts.body as Record<string, unknown> | undefined;

    if (method === 'GET' && p === '/systems') return this.ok(this.systemsInfo());
    if (method === 'GET' && p === '/stats') return this.ok(computeStats(this.syncs));

    const fault = /^\/systems\/([^/]+)\/fault$/.exec(p);
    if (method === 'PUT' && fault) {
      const id = fault[1] as SystemId;
      if (!SYSTEM_IDS.includes(id)) return this.problem(404, 'system_not_found', 'Sistema não encontrado');
      const mode = body?.mode;
      if (!body || typeof body !== 'object' || Object.keys(body).some((k) => k !== 'mode') || !['none', 'timeout', 'server_error', 'rate_limit'].includes(mode as string)) {
        return this.problem(422, 'invalid_fault', 'Modo de falha inválido', { mode: ['use none, timeout, server_error ou rate_limit'] });
      }
      this.faults.set(id, mode as FaultMode);
      return this.ok(this.systemsInfo().find((s) => s.id === id));
    }

    if (p === '/syncs' && method === 'POST') {
      const key = opts.headers?.['Idempotency-Key'];
      if (typeof key !== 'string' || key.length < 8 || key.length > 255) return this.problem(422, 'invalid_idempotency_key', 'Idempotency-Key ausente ou de tamanho inválido', { 'Idempotency-Key': ['de 8 a 255 caracteres'] });
      if (!body || typeof body !== 'object') return this.problem(422, 'invalid_body', 'Corpo inválido');
      const errors: Record<string, string[]> = {};
      if (Object.keys(body).some((k) => k !== 'entity' && k !== 'recordId')) errors.body = ['campos não permitidos'];
      if (body.entity !== 'customer' && body.entity !== 'order') errors.entity = ['use customer ou order'];
      if (typeof body.recordId !== 'string' || !body.recordId) errors.recordId = ['obrigatório'];
      if (Object.keys(errors).length) return this.problem(422, 'invalid_body', 'Corpo inválido', errors);
      const hash = JSON.stringify({ entity: body.entity, recordId: body.recordId });
      const prior = this.idem.get(key);
      if (prior) {
        if (prior.hash !== hash) return this.problem(409, 'idempotency_conflict', 'Chave já usada com outro corpo');
        return this.ok(toPublicSync(prior.sync), 200);
      }
      const record = this.records.find((r) => r.id === body.recordId);
      if (!record) return this.problem(404, 'record_not_found', 'Registro não encontrado');
      if (record.entity !== body.entity) return this.problem(422, 'entity_mismatch', 'O registro não é dessa entidade', { recordId: ['entidade diferente'] });
      this.seq += 1;
      const sync = {
        id: `syn_${String(this.seq).padStart(3, '0')}`,
        entity: body.entity as Entity,
        recordId: record.id,
        status: 'queued' as const,
        createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        finishedAt: null,
        steps: newSteps(body.entity as Entity),
      };
      for (const st of sync.steps) st.request = prepareRequest(st, record);
      this.syncs.unshift(sync as Sync);
      this.idem.set(key, { hash, sync: sync as Sync });
      this.execute(sync as Sync);
      return this.ok(toPublicSync(sync as Sync), 202);
    }

    if (p === '/syncs' && method === 'GET') {
      const status = q.get('status');
      const entity = q.get('entity');
      const page = q.get('page') ?? '1';
      const perPage = q.get('perPage') ?? '20';
      const validPage = /^\d+$/.test(page) && Number(page) >= 1;
      const validPer = /^\d+$/.test(perPage) && Number(perPage) >= 1 && Number(perPage) <= 100;
      if (status && !['queued', 'running', 'retrying', 'succeeded', 'failed'].includes(status)) return this.problem(422, 'invalid_status', 'Status inválido', { status: ['filtro inválido'] });
      if (entity && entity !== 'customer' && entity !== 'order') return this.problem(422, 'invalid_entity', 'Entidade inválida', { entity: ['filtro inválido'] });
      if (!validPage || !validPer) return this.problem(422, 'invalid_paging', 'Paginação inválida');
      const filtered = this.syncs.filter((s) => (!status || s.status === status) && (!entity || s.entity === entity));
      const pp = Number(perPage), pg = Number(page);
      return this.ok({ data: filtered.slice((pg - 1) * pp, pg * pp).map((s) => toPublicSync(s)), meta: { page: pg, perPage: pp, total: filtered.length } });
    }

    const sync = /^\/syncs\/([^/]+)(\/retry)?$/.exec(p);
    if (sync) {
      const found = this.syncs.find((s) => s.id === sync[1]);
      if (!found) return this.problem(404, 'sync_not_found', 'Sincronização não encontrada');
      if (sync[2] && method === 'POST') {
        if (found.status !== 'failed') return this.problem(409, 'sync_not_failed', 'Só é possível repetir sincronizações com falha');
        prepareRetry(found);
        this.execute(found);
        return this.ok(toPublicSync(found), 202);
      }
      if (method === 'GET') return this.ok(toPublicSync(found));
    }

    if (p === '/records' && method === 'GET') {
      const entity = q.get('entity');
      if (!entity) return this.problem(422, 'entity_required', 'Parâmetro entity é obrigatório', { entity: ['obrigatório'] });
      if (entity !== 'customer' && entity !== 'order') return this.problem(422, 'invalid_entity', 'Entidade inválida', { entity: ['use customer ou order'] });
      return this.ok(this.records.filter((r) => r.entity === entity).map((r) => JSON.parse(JSON.stringify(r))));
    }

    return this.problem(404, 'not_found', 'Rota não encontrada');
  }
}
