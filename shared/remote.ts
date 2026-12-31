// Regras dos sistemas simulados, sem I/O. O servidor guarda o estado em SQLite;
// o mock guarda em memória. As duas implementações chamam as mesmas funções.
import type { FaultMode } from './types';

export interface KvStore {
  get(kind: string, key: string): unknown | undefined;
  set(kind: string, key: string, value: unknown): void;
}

export const CLIENT_TIMEOUT_MS = 1200;
export const SIM_HANG_MS = 3000;

/** IDs derivados do número do registro: os dois lados chegam sempre aos mesmos valores. */
export function deriveIds(storefrontId: string): { crm: string; crmOrder: string; erp: string; salesOrder: string; tracking: string } {
  const m = storefrontId.match(/(\d{3})$/);
  if (!m) throw new Error(`id sem número final: ${storefrontId}`);
  const d = m[1];
  return {
    crm: `001DEMO00000${d}`,
    crmOrder: `801DEMO00000${d}`,
    erp: `1000000${d}`,
    salesOrder: `4500000${d}`,
    tracking: `TRK000000${d}`,
  };
}

export type Effect =
  | { kind: 'ok' }
  | { kind: 'http'; status: 503 | 429; retryAfterSec?: number }
  | { kind: 'hang'; commit: boolean };

/** Efeito de uma falha injetada. `timeout` em escrita grava e só depois responde, tarde demais. */
export function faultEffect(mode: FaultMode, write: boolean): Effect {
  switch (mode) {
    case 'none': return { kind: 'ok' };
    case 'server_error': return { kind: 'http', status: 503 };
    case 'rate_limit': return { kind: 'http', status: 429, retryAfterSec: 2 };
    case 'timeout': return { kind: 'hang', commit: write };
  }
}

export interface AccountRow { id: string; name: string }

export const remote = {
  crmUpsertAccount(kv: KvStore, storefrontId: string, name: string): { id: string; created: boolean } {
    const existing = kv.get('crm:account', storefrontId) as AccountRow | undefined;
    if (existing) {
      kv.set('crm:account', storefrontId, { ...existing, name });   // upsert atualiza os campos
      return { id: existing.id, created: false };
    }
    const row = { id: deriveIds(storefrontId).crm, name };
    kv.set('crm:account', storefrontId, row);
    return { id: row.id, created: true };
  },
  crmFindAccount(kv: KvStore, storefrontId: string): string | null {
    return (kv.get('crm:account', storefrontId) as AccountRow | undefined)?.id ?? null;
  },
  crmUpsertOrder(kv: KvStore, storefrontOrderId: string): { id: string; created: boolean } {
    const existing = kv.get('crm:order', storefrontOrderId) as AccountRow | undefined;
    if (existing) return { id: existing.id, created: false };
    const row = { id: deriveIds(storefrontOrderId).crmOrder, name: storefrontOrderId };
    kv.set('crm:order', storefrontOrderId, row);
    return { id: row.id, created: true };
  },
  /** Parceiro pelo id da loja (BusinessPartnerIDByExtSystem). Nome não identifica cliente: homônimos são parceiros distintos. */
  erpFindBusinessPartner(kv: KvStore, storefrontId: string): { id: string; name: string } | null {
    return (kv.get('erp:bp', storefrontId) as { id: string; name: string } | undefined) ?? null;
  },
  erpCreateBusinessPartner(kv: KvStore, name: string, storefrontId: string): string {
    const id = deriveIds(storefrontId).erp;
    kv.set('erp:bp', storefrontId, { id, name });
    return id;
  },
  erpUpdateBusinessPartner(kv: KvStore, storefrontId: string, name: string): void {
    const cur = kv.get('erp:bp', storefrontId) as { id: string } | undefined;
    if (cur) kv.set('erp:bp', storefrontId, { id: cur.id, name });
  },
  /** Pedidos de venda: o ERP real não impede duplicata por referência; o simulador também não. */
  erpSalesOrdersFor(kv: KvStore, purchaseOrderRef: string): string[] {
    const n = (kv.get('erp:so-count', purchaseOrderRef) as number | undefined) ?? 0;
    const out: string[] = [];
    for (let i = 1; i <= n; i++) out.push((kv.get('erp:so', `${purchaseOrderRef}#${i}`) as { id: string }).id);
    return out;
  },
  erpCreateSalesOrder(kv: KvStore, purchaseOrderRef: string, storefrontOrderId: string): string {
    const n = ((kv.get('erp:so-count', purchaseOrderRef) as number | undefined) ?? 0) + 1;
    const id = deriveIds(storefrontOrderId).salesOrder;
    kv.set('erp:so', `${purchaseOrderRef}#${n}`, { id });
    kv.set('erp:so-count', purchaseOrderRef, n);
    return id;
  },
  carrierFindShipment(kv: KvStore, reference: string): string | null {
    return (kv.get('carrier:shipment', reference) as { id: string } | undefined)?.id ?? null;
  },
  carrierCreateShipment(kv: KvStore, reference: string): string {
    const id = deriveIds(reference).tracking;
    kv.set('carrier:shipment', reference, { id });
    return id;
  },
};
