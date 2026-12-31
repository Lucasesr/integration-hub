// API pública (prefixo /api) conforme contracts/integration-hub.yaml.
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { HubError, type Hub } from './hub';
import type { FaultMode, SystemId } from '../../shared/index';

const SYSTEMS: SystemId[] = ['storefront', 'crm', 'erp', 'carrier'];
const FAULTS: FaultMode[] = ['none', 'timeout', 'server_error', 'rate_limit'];
const SYNC_STATUS = ['queued', 'running', 'retrying', 'succeeded', 'failed'];
const ENTITIES = ['customer', 'order'];

function problem(reply: FastifyReply, status: number, code: string, title: string, detail?: string, errors?: Record<string, string[]>) {
  return reply.code(status).type('application/problem+json').send({
    type: `urn:integration-hub:${code}`,
    title,
    status,
    code,
    ...(detail ? { detail } : {}),
    ...(errors ? { errors } : {}),
  });
}

function intParam(v: unknown, def: number, min: number, max: number): number | null {
  if (v === undefined) return def;
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export function buildApi(hub: Hub, corsOrigin: string): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Access-Control-Allow-Origin', corsOrigin);
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
    reply.header('Vary', 'Origin');
    if (req.method === 'OPTIONS') return reply.code(204).send();
    // Um formulário em outro site consegue enviar POST sem corpo; o navegador sempre informa a origem.
    const { origin } = req.headers;
    if (req.method !== 'GET' && origin && corsOrigin !== '*' && origin !== corsOrigin) return problem(reply, 403, 'origin_not_allowed', 'Origem não permitida');
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof HubError) return problem(reply, err.status, err.code, err.message, undefined, err.errors);
    const status = err.statusCode;
    if (status && status < 500) return problem(reply, 422, 'invalid_request', 'Requisição inválida');
    return problem(reply, 500, 'internal_error', 'Erro interno');
  });

  app.get('/api/healthz', async () => ({ ok: true }));

  app.get('/api/systems', async () => hub.systems());

  app.put('/api/systems/:id/fault', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as { mode?: unknown } | null;
    if (!SYSTEMS.includes(id as SystemId)) return problem(reply, 404, 'system_not_found', 'Sistema não encontrado');
    const extra = body && typeof body === 'object' ? Object.keys(body).filter((k) => k !== 'mode') : ['body'];
    if (!body || typeof body !== 'object' || extra.length || !FAULTS.includes(body.mode as FaultMode)) {
      return problem(reply, 422, 'invalid_fault', 'Modo de falha inválido', undefined, { mode: [`use um de: ${FAULTS.join(', ')}`] });
    }
    try {
      return await hub.setFault(id, body.mode as FaultMode);
    } catch (e) {
      if (e instanceof HubError) return problem(reply, e.status, e.code, e.message);
      throw e;
    }
  });

  app.post('/api/syncs', async (req, reply) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 255) {
      return problem(reply, 422, 'invalid_idempotency_key', 'Idempotency-Key ausente ou de tamanho inválido', undefined, { 'Idempotency-Key': ['de 8 a 255 caracteres'] });
    }
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return problem(reply, 422, 'invalid_body', 'Corpo inválido');
    const extra = Object.keys(body).filter((k) => k !== 'entity' && k !== 'recordId');
    const errors: Record<string, string[]> = {};
    if (extra.length) errors.body = [`campos não permitidos: ${extra.join(', ')}`];
    if (!ENTITIES.includes(body.entity as string)) errors.entity = ['use customer ou order'];
    if (typeof body.recordId !== 'string' || !body.recordId) errors.recordId = ['obrigatório'];
    if (Object.keys(errors).length) return problem(reply, 422, 'invalid_body', 'Corpo inválido', undefined, errors);
    try {
      const { sync, replayed } = hub.startSync(key, body.entity as string, body.recordId as string);
      return reply.code(replayed ? 200 : 202).send(sync);
    } catch (e) {
      if (e instanceof HubError) return problem(reply, e.status, e.code, e.message, undefined, e.errors);
      throw e;
    }
  });

  app.get('/api/syncs', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q.status !== undefined && !SYNC_STATUS.includes(q.status)) return problem(reply, 422, 'invalid_status', 'Status inválido', undefined, { status: ['filtro inválido'] });
    if (q.entity !== undefined && !ENTITIES.includes(q.entity)) return problem(reply, 422, 'invalid_entity', 'Entidade inválida', undefined, { entity: ['filtro inválido'] });
    const page = intParam(q.page, 1, 1, 1_000_000);
    const perPage = intParam(q.perPage, 20, 1, 100);
    if (page === null || perPage === null) return problem(reply, 422, 'invalid_paging', 'Paginação inválida', undefined, { page: ['1 a 1000000'], perPage: ['1 a 100'] });
    return hub.listSyncs({ status: q.status, entity: q.entity, page, perPage });
  });

  app.get('/api/syncs/:id', async (req, reply) => {
    try {
      return hub.getSync((req.params as { id: string }).id);
    } catch (e) {
      if (e instanceof HubError) return problem(reply, e.status, e.code, e.message);
      throw e;
    }
  });

  app.post('/api/syncs/:id/retry', async (req, reply) => {
    try {
      return reply.code(202).send(hub.retry((req.params as { id: string }).id));
    } catch (e) {
      if (e instanceof HubError) return problem(reply, e.status, e.code, e.message);
      throw e;
    }
  });

  app.get('/api/records', async (req, reply) => {
    const entity = (req.query as { entity?: string }).entity;
    if (!entity) return problem(reply, 422, 'entity_required', 'Parâmetro entity é obrigatório', undefined, { entity: ['obrigatório'] });
    try {
      return hub.listRecords(entity);
    } catch (e) {
      if (e instanceof HubError) return problem(reply, e.status, e.code, e.message, undefined, e.errors);
      throw e;
    }
  });

  app.get('/api/stats', async () => hub.stats());

  return app;
}
