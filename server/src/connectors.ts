// Conectores reais. Cada etapa envia as mensagens de shared/messages.ts e devolve o que saiu e o que voltou.
// Logs e resultados nunca incluem cabeçalhos. Corpos de resposta são aparados (1,5 KB) e guardados só
// porque os dados são fictícios; um sistema real deveria redigir campos pessoais antes de guardar.
import { XMLParser } from 'fast-xml-parser';
import {
  BP_PATH,
  CRM_API,
  SO_PATH,
  bpCreate,
  bpFind,
  bpUpdate,
  crmQuery,
  crmUpsert,
  joinMessages,
  odataEq,
  odataLiteral,
  parseRetryAfter,
  restRequest,
  soCreate,
  soFind,
  soapCreateShipment,
  type CallResult,
  type RecordItem,
  type Step,
} from '../../shared/index';

export interface ConnectorUrls {
  storefront: string;
  crm: string;
  erp: string;
  carrier: string;
}

type Fail = Extract<CallResult, { ok: false }>;
type Sent = { status: number; headers: Headers; text: string };
type Raw = Sent | { timeout: true } | { network: true };

const MAX_BODY = 1500;
const trimBody = (t: string) => t.trim().slice(0, MAX_BODY);

/** JSON malformado em resposta 2xx não é exceção: vira tentativa registrada e retentável. */
function parseJson<T>(text: string): T | undefined {
  try { return JSON.parse(text) as T; } catch { return undefined; }
}

function errorText(contentType: string, text: string): string {
  const clip = (s: string) => s.slice(0, 160);
  if (contentType.includes('json')) {
    const j: unknown = parseJson(text);
    const odata = (j as { error?: { message?: { value?: string } } } | undefined)?.error?.message?.value;
    if (odata) return clip(odata);
    const first = Array.isArray(j) ? (j[0] as { message?: string } | undefined) : undefined;
    if (first?.message) return clip(String(first.message));
  }
  if (contentType.includes('xml')) {
    const m = /<faultstring>([^<]*)<\/faultstring>/.exec(text);
    if (m) return clip(m[1]);
  }
  return 'Erro do sistema remoto';
}

async function send(url: string, init: RequestInit & { timeoutMs: number }): Promise<Raw> {
  const { timeoutMs, ...rest } = init;
  try {
    const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, headers: res.headers, text: await res.text() };
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return name === 'TimeoutError' || name === 'AbortError' ? { timeout: true } : { network: true };
  }
}

/** Classifica uma resposta. Só 2xx segue. 4xx (exceto 429) é definitivo. */
function fail(r: Raw, request: string): Fail | undefined {
  if ('timeout' in r) return { ok: false, outcome: 'timeout', httpStatus: null, error: 'Tempo esgotado', request };
  if ('network' in r) return { ok: false, outcome: 'server_error', httpStatus: null, error: 'Falha de conexão', request };
  if (r.status === 429) {
    const ra = parseRetryAfter(r.headers.get('retry-after'), Date.now());
    return { ok: false, outcome: 'rate_limit', httpStatus: 429, error: 'Limite de requisições', retryAfterMs: ra ?? 1000, body: trimBody(r.text), request };
  }
  if (r.status >= 500) return { ok: false, outcome: 'server_error', httpStatus: r.status, error: errorText(r.headers.get('content-type') ?? '', r.text), body: trimBody(r.text), request };
  if (r.status >= 400) return { ok: false, outcome: 'rejected', httpStatus: r.status, error: errorText(r.headers.get('content-type') ?? '', r.text), body: trimBody(r.text), request };
  return undefined;
}

const malformed = (status: number, request: string): Fail =>
  ({ ok: false, outcome: 'server_error', httpStatus: status, error: 'Resposta ilegível', request });

const GET = (url: string, headers: Record<string, string>, t: number) => send(url, { method: 'GET', headers, timeoutMs: t });

export class Connectors {
  constructor(private readonly urls: ConnectorUrls, private readonly timeoutMs: number) {}

  private get t() { return this.timeoutMs; }

  async read(record: RecordItem): Promise<CallResult> {
    const sf = record.externalIds.storefront ?? '';
    const path = record.entity === 'customer' ? `/customers/${encodeURIComponent(sf)}` : `/orders/${encodeURIComponent(sf)}`;
    const request = restRequest(path.replace(/%/g, ''));
    const r = await GET(this.urls.storefront + path, { Accept: 'application/json' }, this.t);
    const f = fail(r, request);
    if (f) return f;
    const sent = r as Sent;
    const body = parseJson<{ id?: string }>(sent.text);
    if (!body?.id) return malformed(sent.status, request);
    return { ok: true, id: body.id, status: sent.status, body: trimBody(sent.text), request };
  }

  /** Consulta SOQL e upsert por external id. O PATCH é enviado sempre: dados alterados chegam ao CRM. */
  async crmUpsert(record: RecordItem, object: 'Account' | 'Order'): Promise<CallResult> {
    const sf = record.externalIds.storefront ?? '';
    const q = crmQuery(object, sf);
    const msgs = [q];
    const lookup = async (): Promise<{ id: string | null; text: string } | Fail> => {
      const r = await GET(`${this.urls.crm}${CRM_API}/query?q=${encodeURIComponent(q)}`, { Accept: 'application/json' }, this.t);
      const f = fail(r, joinMessages(msgs));
      if (f) return f;
      const sent = r as Sent;
      const body = parseJson<{ records?: { Id: string }[] }>(sent.text);
      if (!body) return malformed(sent.status, joinMessages(msgs));
      return { id: body.records?.[0]?.Id ?? null, text: trimBody(sent.text) };
    };
    const first = await lookup();
    if ('ok' in first) return first;

    const patchMsg = crmUpsert(object, sf, { Name: record.label });
    msgs.push(patchMsg);
    const url = `${this.urls.crm}${CRM_API}/sobjects/${object}/Storefront_Id__c/${encodeURIComponent(sf)}`;
    const p = await send(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ Name: record.label }), timeoutMs: this.t });
    const pf = fail(p, joinMessages(msgs));
    if (pf) return pf;
    const ps = p as Sent;
    if (ps.status === 201) {
      const created = parseJson<{ id?: string }>(ps.text);
      if (!created?.id) return malformed(ps.status, joinMessages(msgs));
      return { ok: true, id: created.id, status: 201, body: trimBody(ps.text), request: joinMessages(msgs) };
    }
    // 204: já existia e foi atualizado. O id vem da consulta feita antes do PATCH.
    const id = first.id;
    if (!id) return { ok: false, outcome: 'rejected', httpStatus: 204, error: 'Registro não localizado após upsert', request: joinMessages(msgs) };
    return { ok: true, id, status: 204, body: first.text, request: joinMessages(msgs) };
  }

  /** Parceiro pelo id da loja. Existente: atualiza (PATCH). Novo: cria (POST). */
  async erpBusinessPartner(record: RecordItem): Promise<CallResult> {
    const sf = record.externalIds.storefront ?? '';
    const msgs = [bpFind(sf)];
    const filter = odataEq('BusinessPartnerIDByExtSystem', sf);
    const r = await GET(`${this.urls.erp}${BP_PATH}/A_BusinessPartner?$filter=${encodeURIComponent(filter)}`, { Accept: 'application/json' }, this.t);
    const f = fail(r, joinMessages(msgs));
    if (f) return f;
    const found = parseJson<{ d?: { results?: { BusinessPartner: string }[] } }>((r as Sent).text);
    if (!found?.d) return malformed((r as Sent).status, joinMessages(msgs));
    const hit = found.d.results?.[0];
    if (hit) {
      // Atualização: o ERP real exige token CSRF também para PATCH.
      const csrf = await this.csrf(msgs, BP_PATH);
      if (typeof csrf !== 'string') return csrf;
      msgs.push(bpUpdate(hit.BusinessPartner, record.label, sf));
      const p = await send(`${this.urls.erp}${BP_PATH}/A_BusinessPartner(${encodeURIComponent(odataLiteral(hit.BusinessPartner))})`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf, 'If-Match': '*' },
        body: JSON.stringify({ OrganizationBPName1: record.label, BusinessPartnerIDByExtSystem: sf }),
        timeoutMs: this.t,
      });
      const pf = fail(p, joinMessages(msgs));
      if (pf) return pf;
      return { ok: true, id: hit.BusinessPartner, status: (p as Sent).status, body: trimBody((r as Sent).text), request: joinMessages(msgs) };
    }
    return this.odataCreate(msgs, `${BP_PATH}/A_BusinessPartner`, BP_PATH, bpCreate(record.label, sf), { BusinessPartnerCategory: '2', OrganizationBPName1: record.label, BusinessPartnerIDByExtSystem: sf }, (d) => d.BusinessPartner as string);
  }

  /** Pedido de venda: busca pela referência do cliente e cria só se não existir. */
  async erpSalesOrder(record: RecordItem): Promise<CallResult> {
    const sf = record.externalIds.storefront ?? '';
    const msgs = [soFind(sf)];
    const filter = odataEq('PurchaseOrderByCustomer', sf);
    const r = await GET(`${this.urls.erp}${SO_PATH}/A_SalesOrder?$filter=${encodeURIComponent(filter)}`, { Accept: 'application/json' }, this.t);
    const f = fail(r, joinMessages(msgs));
    if (f) return f;
    const found = parseJson<{ d?: { results?: { SalesOrder: string }[] } }>((r as Sent).text);
    if (!found?.d) return malformed((r as Sent).status, joinMessages(msgs));
    const hit = found.d.results?.[0];
    if (hit) return { ok: true, id: hit.SalesOrder, status: (r as Sent).status, body: trimBody((r as Sent).text), request: joinMessages(msgs) };
    return this.odataCreate(msgs, `${SO_PATH}/A_SalesOrder`, SO_PATH, soCreate(sf), { SalesOrderType: 'OR', PurchaseOrderByCustomer: sf }, (d) => d.SalesOrder as string);
  }

  private async csrf(msgs: string[], servicePath: string): Promise<string | Fail> {
    const msg = `GET ${servicePath}/\nX-CSRF-Token: Fetch`;
    msgs.push(msg);
    const r = await send(this.urls.erp + servicePath + '/', { method: 'GET', headers: { 'X-CSRF-Token': 'Fetch', Accept: 'application/json' }, timeoutMs: this.t });
    const f = fail(r, joinMessages(msgs));
    if (f) return f;
    const token = (r as Sent).headers.get('x-csrf-token');
    return token ?? { ok: false, outcome: 'rejected', httpStatus: (r as Sent).status, error: 'Token CSRF ausente', request: joinMessages(msgs) };
  }

  private async odataCreate(msgs: string[], entityPath: string, servicePath: string, postMsg: string, body: Record<string, unknown>, pick: (d: Record<string, unknown>) => string): Promise<CallResult> {
    const csrf = await this.csrf(msgs, servicePath);
    if (typeof csrf !== 'string') return csrf;
    msgs.push(postMsg);
    const r = await send(this.urls.erp + entityPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body),
      timeoutMs: this.t,
    });
    const f = fail(r, joinMessages(msgs));
    if (f) return f;
    const sent = r as Sent;
    const d = parseJson<{ d?: Record<string, unknown> }>(sent.text)?.d;
    if (!d) return malformed(sent.status, joinMessages(msgs));
    return { ok: true, id: pick(d), status: sent.status, body: trimBody(sent.text), request: joinMessages(msgs) };
  }

  async carrierShipment(record: RecordItem): Promise<CallResult> {
    const sf = record.externalIds.storefront ?? '';
    const request = soapCreateShipment(sf);
    const r = await send(`${this.urls.carrier}/soap`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"CreateShipment"' },
      body: request,
      timeoutMs: this.t,
    });
    const f = fail(r, request);
    if (f) return f;
    const sent = r as Sent;
    if (/<!DOCTYPE|<!ENTITY/i.test(sent.text)) return { ok: false, outcome: 'rejected', httpStatus: sent.status, error: 'DTD recusado', request };
    let trk: unknown;
    try {
      const doc = new XMLParser({ ignoreAttributes: true, processEntities: false, removeNSPrefix: true }).parse(sent.text) as { Envelope?: { Body?: { CreateShipmentResponse?: { TrackingNumber?: unknown } } } };
      trk = doc.Envelope?.Body?.CreateShipmentResponse?.TrackingNumber;
    } catch {
      return malformed(sent.status, request);
    }
    if (!trk) return malformed(sent.status, request);
    return { ok: true, id: String(trk), status: sent.status, body: trimBody(sent.text), request };
  }

  /** Despacha a etapa pelo passo canônico. Exceções não tratadas são pegas pelo motor. */
  call(step: Step, record: RecordItem): Promise<CallResult> {
    switch (step.key) {
      case 'read-storefront': return this.read(record);
      case 'upsert-crm': return this.crmUpsert(record, 'Account');
      case 'upsert-crm-order': return this.crmUpsert(record, 'Order');
      case 'upsert-erp': return this.erpBusinessPartner(record);
      case 'create-erp-order': return this.erpSalesOrder(record);
      case 'request-shipment': return this.carrierShipment(record);
      default: return Promise.resolve({ ok: false, outcome: 'rejected', httpStatus: null, error: 'etapa desconhecida', request: step.request });
    }
  }
}
