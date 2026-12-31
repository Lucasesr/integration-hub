// Serviço da API: sincronizações, idempotência, retomada e estado dos sistemas.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  newSteps,
  prepareRetry,
  runSync,
  toPublicSync,
  type Entity,
  type EnginePorts,
  type FaultMode,
  type RecordItem,
  type Stats,
  type Sync,
  type SystemId,
  type SystemInfo,
  type Timing,
  type Fixture,
  PRODUCTION_TIMING,
  prepareRequest,
  computeStats,
} from '../../shared/index';

import { log } from './log';
import { Connectors, type ConnectorUrls } from './connectors';

export class HubError extends Error {
  constructor(public status: number, public code: string, message: string, public errors?: Record<string, string[]>) {
    super(message);
  }
}

interface SyncRow { id: string; seq: number; entity: string; record_id: string; status: string; created_at: string; finished_at: string | null; idem_key: string | null; request_hash: string | null; doc: string }
interface RecordRow { id: string; entity: string; label: string; updated_at: string; external_ids: string }

export interface HubOptions {
  urls: ConnectorUrls;
  clientTimeoutMs: number;
  timing?: Timing;
  systemsInfo: SystemInfo[];
  /** Repassa a falha ao sistema simulado (serviço separado). */
  pushFault: (system: SystemId, mode: FaultMode) => Promise<void>;
  seedFixture?: Fixture;
  pollMs?: number;
  /** Base da espera após falha do motor (dobra a cada falha, teto de 8 s). */
  engineBackoffMs?: number;
  /** Gancho de teste: roda antes de cada gravação do motor. */
  beforePersist?: () => void;
}

const ACTIVE = ['queued', 'running', 'retrying'];
const SYSTEM_IDS: SystemId[] = ['storefront', 'crm', 'erp', 'carrier'];

export class Hub {
  private readonly db: DatabaseSync;
  private readonly connectors: Connectors;
  private readonly timing: Timing;
  private readonly active = new Set<string>();
  /** Um registro por vez: duas sincronizações do mesmo pedido não rodam juntas (evita pedido duplicado no ERP). */
  private readonly busyRecords = new Set<string>();
  private readonly latencies: Record<SystemId, number[]> = { storefront: [], crm: [], erp: [], carrier: [] };
  private readonly faults = new Map<SystemId, FaultMode>();
  private timer: NodeJS.Timeout | null = null;

  constructor(db: DatabaseSync, private readonly opts: HubOptions) {
    this.db = db;
    this.connectors = new Connectors(opts.urls, opts.clientTimeoutMs);
    this.timing = opts.timing ?? PRODUCTION_TIMING;
    this.migrate();
    if (opts.seedFixture) this.seed(opts.seedFixture);
    for (const s of SYSTEM_IDS) this.faults.set(s, (this.db.prepare('SELECT mode FROM faults WHERE system = ?').get(s) as { mode: FaultMode } | undefined)?.mode ?? 'none');
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, entity TEXT NOT NULL, label TEXT NOT NULL, updated_at TEXT NOT NULL, external_ids TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS syncs (
        id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, entity TEXT NOT NULL, record_id TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT,
        idem_key TEXT UNIQUE, request_hash TEXT, doc TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS syncs_status ON syncs (status);
      CREATE TABLE IF NOT EXISTS faults (system TEXT PRIMARY KEY, mode TEXT NOT NULL);`);
  }

  private seed(f: Fixture): void {
    if (this.db.prepare("SELECT v FROM meta WHERE k = 'seeded'").get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of f.records) this.insertRecord(r);
      for (const s of f.syncs) this.insertSyncRow(s, null, null);
      this.db.prepare("INSERT INTO meta (k, v) VALUES ('seeded', '1')").run();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    log('info', 'seed.done', { records: f.records.length, syncs: f.syncs.length });
  }

  private insertRecord(r: RecordItem): void {
    this.db.prepare('INSERT INTO records (id, entity, label, updated_at, external_ids) VALUES (?, ?, ?, ?, ?)').run(r.id, r.entity, r.label, r.updatedAt, JSON.stringify(r.externalIds));
  }

  private insertSyncRow(s: Sync, idemKey: string | null, hash: string | null): void {
    const seq = Number(s.id.replace(/\D/g, ''));
    this.db.prepare('INSERT INTO syncs (id, seq, entity, record_id, status, created_at, finished_at, idem_key, request_hash, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, seq, s.entity, s.recordId, s.status, s.createdAt, s.finishedAt, idemKey, hash, JSON.stringify(s));
  }

  private saveSync(s: Sync): void {
    this.db.prepare('UPDATE syncs SET status = ?, finished_at = ?, doc = ? WHERE id = ?').run(s.status, s.finishedAt, JSON.stringify(s), s.id);
  }

  private loadSync(id: string): Sync | undefined {
    const row = this.db.prepare('SELECT doc FROM syncs WHERE id = ?').get(id) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as Sync) : undefined;
  }

  private recordById(id: string): RecordItem | undefined {
    const row = this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) as RecordRow | undefined;
    return row ? this.toRecord(row) : undefined;
  }

  private toRecord(row: RecordRow): RecordItem {
    return { id: row.id, entity: row.entity as Entity, label: row.label, updatedAt: row.updated_at, externalIds: JSON.parse(row.external_ids) };
  }

  /** Portas do motor: mensagens reais, persistência em SQLite e medição de latência. */
  private ports(): EnginePorts {
    return {
      prepare: (sync, step) => prepareRequest(step, this.recordById(sync.recordId)!),
      call: async (sync, step) => {
        const record = this.recordById(sync.recordId)!;
        const started = Date.now();
        const result = await this.connectors.call(step, record);
        const lat = this.latencies[step.system];
        lat.push(Date.now() - started);
        if (lat.length > 20) lat.shift();
        log(result.ok ? 'info' : 'warn', 'attempt', {
          syncId: sync.id, step: step.key, system: step.system, outcome: result.ok ? 'success' : result.outcome,
          httpStatus: result.ok ? 200 : result.httpStatus,
        });
        return result;
      },
      onSucceeded: (sync, step, id) => {
        if (step.system === 'storefront') return;
        const record = this.recordById(sync.recordId);
        if (!record) return;
        record.externalIds[step.system] = id;
        record.updatedAt = new Date().toISOString();
        this.db.prepare('UPDATE records SET external_ids = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(record.externalIds), record.updatedAt, record.id);
      },
      persist: (sync) => { this.opts.beforePersist?.(); this.saveSync(sync); },
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      random: () => Math.random(),
    };
  }

  start(): void {
    this.kick();
    this.timer = setInterval(() => this.kick(), this.opts.pollMs ?? 200);
    for (const [s, m] of this.faults) if (m !== 'none') void this.opts.pushFault(s, m).catch(() => undefined);
  }

  private stopped = false;
  private readonly engineFailures = new Map<string, { count: number; retryAt: number }>();
  private readonly inflight = new Set<Promise<unknown>>();
  static readonly ENGINE_FAILURE_LIMIT = 5;

  /**
   * Para de aceitar trabalho, espera (até timeoutMs) as execuções em andamento e só então
   * retorna, para que o chamador feche o banco depois. Depois disso kick() não faz nada.
   */
  async stop(timeoutMs = 5000): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.inflight]),
      new Promise<void>((r) => { t = setTimeout(r, timeoutMs); }),
    ]);
    if (t) clearTimeout(t);
  }

  /** Retoma sincronizações pendentes (após restart, ou logo após criar uma nova). */
  kick(): void {
    if (this.stopped) return;
    const rows = this.db.prepare(`SELECT id FROM syncs WHERE status IN (${ACTIVE.map(() => '?').join(',')}) ORDER BY seq`).all(...ACTIVE) as { id: string }[];
    for (const { id } of rows) {
      if (this.active.has(id)) continue;
      // Falha do motor: espera o prazo (vale também para o poll) e, no limite, desiste até reiniciar.
      const failure = this.engineFailures.get(id);
      if (failure && (failure.count >= Hub.ENGINE_FAILURE_LIMIT || Date.now() < failure.retryAt)) continue;
      const sync = this.loadSync(id);
      if (!sync || this.busyRecords.has(sync.recordId)) continue;   // o registro já tem uma execução: espera
      this.active.add(id);
      this.busyRecords.add(sync.recordId);
      const run = runSync(sync, this.ports(), this.timing)
        .then(() => { this.engineFailures.delete(id); })
        .catch((e) => {
          // Falha fora da chamada guardada (ex.: disco cheio). O poll retoma quando o prazo vencer.
          const n = (this.engineFailures.get(id)?.count ?? 0) + 1;
          const wait = Math.min(8000, (this.opts.engineBackoffMs ?? 250) * 2 ** n);
          this.engineFailures.set(id, { count: n, retryAt: Date.now() + wait });
          log('error', 'engine.failed', { syncId: id, reason: (e as Error).name, attempt: n });
        })
        .finally(() => {
          this.active.delete(id);
          this.busyRecords.delete(sync.recordId);
          this.inflight.delete(run);
          this.kick();
        });
      this.inflight.add(run);
    }
  }

  /** Espera as sincronizações ativas terminarem (usado pelos testes). */
  async idle(timeoutMs = 20_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (this.active.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  }

  startSync(idemKey: string, entity: string, recordId: string): { sync: Sync; replayed: boolean } {
    if (entity !== 'customer' && entity !== 'order') throw new HubError(422, 'invalid_entity', 'Entidade inválida', { entity: ['use customer ou order'] });
    const hash = createHash('sha256').update(JSON.stringify({ entity, recordId })).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    let outcome: { sync: Sync; replayed: boolean } | { error: HubError };
    try {
      const existing = this.db.prepare('SELECT * FROM syncs WHERE idem_key = ?').get(idemKey) as SyncRow | undefined;
      if (existing) {
        outcome = existing.request_hash !== hash
          ? { error: new HubError(409, 'idempotency_conflict', 'Chave já usada com outro corpo') }
          : { sync: toPublicSync(JSON.parse(existing.doc) as Sync), replayed: true };
      } else {
        const record = this.recordById(recordId);
        if (!record) throw new HubError(404, 'record_not_found', 'Registro não encontrado');
        if (record.entity !== entity) throw new HubError(422, 'entity_mismatch', 'O registro não é dessa entidade', { recordId: ['entidade diferente'] });
        const maxSeq = (this.db.prepare('SELECT COALESCE(MAX(seq), 24) AS m FROM syncs').get() as { m: number }).m;
        const id = `syn_${String(maxSeq + 1).padStart(3, '0')}`;
        const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        const steps = newSteps(entity as Entity);
        const sync: Sync = { id, entity: entity as Entity, recordId, status: 'queued', createdAt: now, finishedAt: null, steps };
        for (const st of steps) st.request = prepareRequest(st, record);
        this.insertSyncRow(sync, idemKey, hash);
        outcome = { sync: toPublicSync(sync), replayed: false };
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    if ('error' in outcome) throw outcome.error;
    if (!outcome.replayed) {
      log('info', 'sync.queued', { syncId: outcome.sync.id, entity });
      this.kick();
    }
    return outcome;
  }

  retry(id: string): Sync {
    const sync = this.loadSync(id);
    if (!sync) throw new HubError(404, 'sync_not_found', 'Sincronização não encontrada');
    if (sync.status !== 'failed') throw new HubError(409, 'sync_not_failed', 'Só é possível repetir sincronizações com falha');
    prepareRetry(sync);
    this.saveSync(sync);
    log('info', 'sync.retry', { syncId: id });
    this.kick();
    return toPublicSync(sync);
  }

  getSync(id: string): Sync {
    const s = this.loadSync(id);
    if (!s) throw new HubError(404, 'sync_not_found', 'Sincronização não encontrada');
    return toPublicSync(s);
  }

  listSyncs(q: { status?: string; entity?: string; page: number; perPage: number }): { data: Sync[]; meta: { page: number; perPage: number; total: number } } {
    const where: string[] = [];
    const args: string[] = [];
    if (q.status) { where.push('status = ?'); args.push(q.status); }
    if (q.entity) { where.push('entity = ?'); args.push(q.entity); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM syncs ${clause}`).get(...args) as { n: number }).n;
    const rows = this.db.prepare(`SELECT doc FROM syncs ${clause} ORDER BY seq DESC LIMIT ? OFFSET ?`).all(...args, q.perPage, (q.page - 1) * q.perPage) as { doc: string }[];
    return { data: rows.map((r) => toPublicSync(JSON.parse(r.doc) as Sync)), meta: { page: q.page, perPage: q.perPage, total } };
  }

  listRecords(entity: string): RecordItem[] {
    if (entity !== 'customer' && entity !== 'order') throw new HubError(422, 'invalid_entity', 'Entidade inválida', { entity: ['use customer ou order'] });
    return (this.db.prepare('SELECT * FROM records WHERE entity = ? ORDER BY id').all(entity) as unknown as RecordRow[]).map((r) => this.toRecord(r));
  }

  stats(): Stats {
    const rows = this.db.prepare('SELECT doc FROM syncs').all() as { doc: string }[];
    return computeStats(rows.map((r) => JSON.parse(r.doc) as Sync));
  }

  systems(): SystemInfo[] {
    return this.opts.systemsInfo.map((info) => {
      const fault = this.faults.get(info.id) ?? 'none';
      const lat = this.latencies[info.id];
      const latencyMs = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : info.latencyMs;
      const health = fault === 'none' ? 'healthy' : fault === 'server_error' ? 'down' : 'degraded';
      return { ...info, fault, health, latencyMs };
    });
  }

  async setFault(id: string, mode: FaultMode): Promise<SystemInfo> {
    if (!SYSTEM_IDS.includes(id as SystemId)) throw new HubError(404, 'system_not_found', 'Sistema não encontrado');
    this.faults.set(id as SystemId, mode);
    this.db.prepare('INSERT INTO faults (system, mode) VALUES (?, ?) ON CONFLICT (system) DO UPDATE SET mode = excluded.mode').run(id, mode);
    try {
      await this.opts.pushFault(id as SystemId, mode);
    } catch {
      log('warn', 'fault.push_failed', { system: id });
    }
    log('info', 'fault.set', { system: id, mode });
    return this.systems().find((s) => s.id === id)!;
  }
}
