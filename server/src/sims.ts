// Quatro sistemas simulados, cada um um serviço HTTP próprio. Falam formatos parecidos
// com os reais (JSON REST, consulta SOQL e upsert por external id, OData V2 com CSRF, SOAP),
// mas NÃO são implementações completas: ver README, "O que é simulado".
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { XMLParser } from 'fast-xml-parser';
import { faultEffect, remote, SIM_HANG_MS, type FaultMode, type KvStore } from '../../shared/index';
import { xmlEscape } from '../../shared/protocol';
import { randomUUID } from 'node:crypto';

const FAULTS: readonly FaultMode[] = ['none', 'timeout', 'server_error', 'rate_limit'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface SimState { fault: FaultMode }

/** Monta a parte comum: admin de falhas, healthz e o tratamento do efeito da falha. */
function base(name: string): { app: FastifyInstance; state: SimState } {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const state: SimState = { fault: 'none' };
  app.get('/healthz', async () => ({ ok: true, system: name }));
  app.get('/__admin/fault', async () => ({ fault: state.fault }));
  app.put('/__admin/fault', async (req, reply) => {
    const mode = (req.body as { mode?: unknown } | null)?.mode;
    if (typeof mode !== 'string' || !FAULTS.includes(mode as FaultMode)) return reply.code(422).send({ error: 'invalid_mode' });
    state.fault = mode as FaultMode;
    return { fault: state.fault };
  });
  return { app, state };
}

/** Aplica a falha antes da operação. Retorna true se a resposta já foi enviada. */
async function applyFault(
  state: SimState,
  write: boolean,
  reply: FastifyReply,
  errors: { http503: () => { code: number; body: unknown; type?: string; headers?: Record<string, string> } },
  operation: () => void,
): Promise<boolean> {
  const eff = faultEffect(state.fault, write);
  if (eff.kind === 'http') {
    const e = errors.http503();
    reply.code(eff.status === 429 ? 429 : e.code);
    if (eff.status === 429) reply.header('Retry-After', String(eff.retryAfterSec ?? 1));
    if (e.type) reply.type(e.type);
    if (e.headers) for (const [k, v] of Object.entries(e.headers)) reply.header(k, v);
    await reply.send(e.body);
    return true;
  }
  if (eff.kind === 'hang') {
    if (eff.commit) operation();   // escrita gravada antes da resposta ficar lenta
    await sleep(SIM_HANG_MS);
    await reply.code(504).send({ error: 'gateway_timeout_simulated' });
    return true;
  }
  return false;
}

export function storefrontApp(kv: KvStore): FastifyInstance {
  const { app, state } = base('storefront');
  app.get('/customers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (await applyFault(state, false, reply, { http503: () => ({ code: 503, body: { error: 'unavailable' }, type: 'application/json' }) }, () => {})) return;
    const row = kv.get('storefront:customer', id);
    if (!row) return reply.code(404).send({ error: 'not_found' });
    return row;
  });
  app.get('/orders/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (await applyFault(state, false, reply, { http503: () => ({ code: 503, body: { error: 'unavailable' }, type: 'application/json' }) }, () => {})) return;
    const row = kv.get('storefront:order', id);
    if (!row) return reply.code(404).send({ error: 'not_found' });
    return row;
  });
  return app;
}

/** Consulta SOQL aceita só as duas formas usadas pelo hub; o literal é desescapado com cuidado. */
const SOQL_RE = /^SELECT (Id, Name|Id, AccountId) FROM (Account|Order) WHERE (Storefront_Id__c) = '((?:\\.|[^'\\])*)' LIMIT 1$/;

export function crmApp(kv: KvStore): FastifyInstance {
  const { app, state } = base('crm');
  const sfError = (code: string, message: string) => [{ message, errorCode: code }];
  app.get('/services/data/v60.0/query', async (req, reply) => {
    const q = String((req.query as { q?: string }).q ?? '');
    const m = SOQL_RE.exec(q);
    if (!m) return reply.code(400).send(sfError('MALFORMED_QUERY', 'consulta não suportada pela simulação'));
    const [, fields, object, , rawLiteral] = m;
    const value = rawLiteral.replace(/\\(.)/g, '$1');
    if (await applyFault(state, false, reply, { http503: () => ({ code: 503, body: sfError('SERVER_UNAVAILABLE', 'Serviço indisponível'), type: 'application/json' }) }, () => {})) return;
    const kind = object === 'Account' ? 'crm:account' : 'crm:order';
    const row = kv.get(kind, value) as { id: string; name: string } | undefined;
    const record = fields === 'Id, Name'
      ? { attributes: { type: object }, Id: row?.id, Name: row?.name }
      : { attributes: { type: object }, Id: row?.id, AccountId: null };
    const records = row ? [record] : [];
    return { totalSize: records.length, done: true, records };
  });
  // Upsert por external id: PATCH /sobjects/{Object}/{ExternalField}/{value}. 201 cria, 204 atualiza.
  app.patch('/services/data/v60.0/sobjects/:object/:field/:value', async (req, reply) => {
    const { object, value } = req.params as { object: string; value: string };
    const name = String((req.body as { Name?: unknown } | null)?.Name ?? '');
    if (!name) return reply.code(400).send(sfError('REQUIRED_FIELD_MISSING', 'Name é obrigatório'));
    if (object !== 'Account' && object !== 'Order') return reply.code(404).send(sfError('NOT_FOUND', 'sObject não existe'));
    let created = false;
    let id = '';
    const doWrite = () => {
      const r = object === 'Account' ? remote.crmUpsertAccount(kv, value, name) : remote.crmUpsertOrder(kv, value);
      created = r.created; id = r.id;
    };
    if (await applyFault(state, true, reply, { http503: () => ({ code: 503, body: sfError('SERVER_UNAVAILABLE', 'Serviço indisponível'), type: 'application/json' }) }, doWrite)) return;
    doWrite();
    if (created) return reply.code(201).send({ id, success: true, errors: [] });
    return reply.code(204).send();
  });
  return app;
}

const SAP_BP = '/sap/opu/odata/sap/API_BUSINESS_PARTNER';
const SAP_SO = '/sap/opu/odata/sap/API_SALES_ORDER_SRV';

export function erpApp(kv: KvStore): FastifyInstance {
  const { app, state } = base('erp');
  const csrf = new Set<string>();
  const odataError = (code: string, message: string) => ({ error: { code, message: { lang: 'pt', value: message } } });
  const unavailable = () => ({ code: 503, body: odataError('SERVICE_UNAVAILABLE', 'Serviço indisponível'), type: 'application/json' });

  // CSRF: o cliente pede o token com X-CSRF-Token: Fetch e o envia nas escritas.
  app.get('/sap/opu/odata/sap/:service/', async (req, reply) => {
    if (req.headers['x-csrf-token'] !== 'Fetch') return reply.code(400).send(odataError('BAD_REQUEST', 'Token Fetch ausente'));
    const token = randomUUID();
    csrf.add(token);
    if (csrf.size > 1000) csrf.delete(csrf.values().next().value!);   // o mais antigo sai: a lista não cresce sem fim
    reply.header('X-CSRF-Token', token);
    return reply.code(200).send({ d: { ServiceVersion: '2' } });
  });

  app.get(`${SAP_BP}/A_BusinessPartner`, async (req, reply) => {
    const filter = String((req.query as { $filter?: string })['$filter'] ?? '');
    const m = /^BusinessPartnerIDByExtSystem eq '((?:''|[^'])*)'$/.exec(filter);
    if (!m) return reply.code(400).send(odataError('FILTER_NOT_SUPPORTED', 'filtro não suportado pela simulação'));
    if (await applyFault(state, false, reply, { http503: unavailable }, () => {})) return;
    const hit = remote.erpFindBusinessPartner(kv, m[1].replace(/''/g, "'"));
    return { d: { results: hit ? [{ BusinessPartner: hit.id }] : [] } };
  });
  app.post(`${SAP_BP}/A_BusinessPartner`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.OrganizationBPName1 !== 'string' || typeof body.BusinessPartnerIDByExtSystem !== 'string') {
      return reply.code(400).send(odataError('INVALID_BODY', 'OrganizationBPName1 e BusinessPartnerIDByExtSystem são obrigatórios'));
    }
    if (!csrf.has(String(req.headers['x-csrf-token'] ?? ''))) return reply.code(403).send(odataError('CSRF_TOKEN_INVALID', 'Token CSRF inválido'));
    let id = '';
    const doWrite = () => { id = remote.erpCreateBusinessPartner(kv, body.OrganizationBPName1 as string, body.BusinessPartnerIDByExtSystem as string); };
    if (await applyFault(state, true, reply, { http503: unavailable }, doWrite)) return;
    doWrite();
    return reply.code(201).send({ d: { BusinessPartner: id } });
  });
  // Atualização do parceiro: PATCH .../A_BusinessPartner('{id}') com If-Match.
  app.patch(`${SAP_BP}/A_BusinessPartner*`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!csrf.has(String(req.headers['x-csrf-token'] ?? ''))) return reply.code(403).send(odataError('CSRF_TOKEN_INVALID', 'Token CSRF inválido'));
    const idMatch = /^\('([^']+)'\)$/.exec(String((req.params as { '*': string })['*'] ?? ''));
    if (!idMatch || typeof body.BusinessPartnerIDByExtSystem !== 'string' || typeof body.OrganizationBPName1 !== 'string') {
      return reply.code(400).send(odataError('INVALID_BODY', 'chave ou campos inválidos'));
    }
    const doWrite = () => remote.erpUpdateBusinessPartner(kv, body.BusinessPartnerIDByExtSystem as string, body.OrganizationBPName1 as string);
    if (await applyFault(state, true, reply, { http503: unavailable }, doWrite)) return;
    doWrite();
    return reply.code(204).send();
  });
  app.get(`${SAP_SO}/A_SalesOrder`, async (req, reply) => {
    const filter = String((req.query as { $filter?: string })['$filter'] ?? '');
    const m = /^PurchaseOrderByCustomer eq '((?:''|[^'])*)'$/.exec(filter);
    if (!m) return reply.code(400).send(odataError('FILTER_NOT_SUPPORTED', 'filtro não suportado pela simulação'));
    if (await applyFault(state, false, reply, { http503: unavailable }, () => {})) return;
    const ids = remote.erpSalesOrdersFor(kv, m[1].replace(/''/g, "'"));
    return { d: { results: ids.map((id) => ({ SalesOrder: id })) } };
  });
  // Sem deduplicação no simulador: um segundo POST com a mesma referência cria outro pedido (o motor evita isso).
  app.post(`${SAP_SO}/A_SalesOrder`, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.PurchaseOrderByCustomer !== 'string') return reply.code(400).send(odataError('INVALID_BODY', 'PurchaseOrderByCustomer é obrigatório'));
    if (!csrf.has(String(req.headers['x-csrf-token'] ?? ''))) return reply.code(403).send(odataError('CSRF_TOKEN_INVALID', 'Token CSRF inválido'));
    let id = '';
    const doWrite = () => { id = remote.erpCreateSalesOrder(kv, body.PurchaseOrderByCustomer as string, body.PurchaseOrderByCustomer as string); };
    if (await applyFault(state, true, reply, { http503: unavailable }, doWrite)) return;
    doWrite();
    return reply.code(201).send({ d: { SalesOrder: id } });
  });
  return app;
}

// Parser XML com entidades externas e DTD desligados. Documentos com DOCTYPE são recusados antes do parse.
const xmlParser = new XMLParser({ ignoreAttributes: true, processEntities: false, removeNSPrefix: true, allowBooleanAttributes: false, parseTagValue: false });

export function carrierApp(kv: KvStore): FastifyInstance {
  const { app, state } = base('carrier');
  app.addContentTypeParser(['text/xml', 'application/soap+xml'], { parseAs: 'string' }, (_req, body, done) => done(null, body));
  const fault = (code: string, text: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault><faultcode>${code}</faultcode><faultstring>${xmlEscape(text)}</faultstring></soap:Fault></soap:Body></soap:Envelope>`;
  app.post('/soap', async (req, reply) => {
    const xml = typeof req.body === 'string' ? req.body : '';
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return reply.code(400).type('text/xml').send(fault('soap:Client', 'DTD não permitido'));
    let reference = '';
    try {
      const doc = xmlParser.parse(xml) as { Envelope?: { Body?: { CreateShipment?: { Reference?: unknown } } } };
      reference = String(doc.Envelope?.Body?.CreateShipment?.Reference ?? '');
    } catch {
      return reply.code(400).type('text/xml').send(fault('soap:Client', 'XML inválido'));
    }
    if (!reference) return reply.code(400).type('text/xml').send(fault('soap:Client', 'Reference é obrigatório'));
    const soapErr = () => ({
      code: 500,
      body: fault('soap:Server', 'Serviço indisponível'),
      type: 'text/xml',
    });
    let trk = '';
    const doWrite = () => { trk = remote.carrierCreateShipment(kv, reference); };
    if (await applyFault(state, true, reply, { http503: soapErr }, doWrite)) return;
    doWrite();
    reply.type('text/xml');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><CreateShipmentResponse><TrackingNumber>${xmlEscape(trk)}</TrackingNumber></CreateShipmentResponse></soap:Body></soap:Envelope>`;
  });
  return app;
}
