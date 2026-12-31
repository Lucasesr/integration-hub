// Cliente tipado sobre o transporte. Igual para mock e HTTP.
import { ApiError, type Transport } from './types';
import type { Entity, FaultMode, RecordItem, Stats, Sync, SystemId, SystemInfo } from '../../../shared/index';

export interface SyncPage { data: Sync[]; meta: { page: number; perPage: number; total: number } }

export function createClient(t: Transport) {
  async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<T> {
    const r = await t.request(method, path, opts);
    if (r.status >= 400) {
      const p = (r.body ?? {}) as { code?: string; title?: string };
      throw new ApiError(r.status, p.code ?? 'error', p.title ?? 'Erro');
    }
    return r.body as T;
  }
  return {
    systems: () => call<SystemInfo[]>('GET', '/api/systems'),
    setFault: (id: SystemId, mode: FaultMode) => call<SystemInfo>('PUT', `/api/systems/${id}/fault`, { body: { mode } }),
    syncs: (q: { status?: string; entity?: string; page?: number; perPage?: number } = {}) => {
      const p = new URLSearchParams();
      if (q.status) p.set('status', q.status);
      if (q.entity) p.set('entity', q.entity);
      p.set('page', String(q.page ?? 1));
      p.set('perPage', String(q.perPage ?? 20));
      return call<SyncPage>('GET', `/api/syncs?${p}`);
    },
    sync: (id: string) => call<Sync>('GET', `/api/syncs/${encodeURIComponent(id)}`),
    startSync: (entity: Entity, recordId: string, key: string) =>
      call<Sync>('POST', '/api/syncs', { body: { entity, recordId }, headers: { 'Idempotency-Key': key } }),
    retrySync: (id: string) => call<Sync>('POST', `/api/syncs/${encodeURIComponent(id)}/retry`),
    records: (entity: Entity) => call<RecordItem[]>('GET', `/api/records?entity=${entity}`),
    stats: () => call<Stats>('GET', '/api/stats'),
  };
}
export type Client = ReturnType<typeof createClient>;
