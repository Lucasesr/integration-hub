// Ordem canônica das etapas (fixture `flows`). Fonte única para servidor e mock.
import type { Entity, Protocol, Step, SystemId } from './types';

export interface StepDef {
  key: string;
  system: SystemId;
  protocol: Protocol;
  operation: string;
}

export const FLOWS: Record<Entity, StepDef[]> = {
  customer: [
    { key: 'read-storefront', system: 'storefront', protocol: 'REST', operation: 'GET /customers/{id}' },
    { key: 'upsert-crm', system: 'crm', protocol: 'SOQL', operation: 'Query + upsert Account' },
    { key: 'upsert-erp', system: 'erp', protocol: 'ODATA', operation: 'POST A_BusinessPartner' },
  ],
  order: [
    { key: 'read-storefront', system: 'storefront', protocol: 'REST', operation: 'GET /orders/{id}' },
    { key: 'upsert-crm-order', system: 'crm', protocol: 'SOQL', operation: 'Query + upsert Order' },
    { key: 'create-erp-order', system: 'erp', protocol: 'ODATA', operation: 'POST A_SalesOrder' },
    { key: 'request-shipment', system: 'carrier', protocol: 'SOAP', operation: 'CreateShipment' },
  ],
};

/** Cria os passos pendentes de um fluxo. `request` é preenchido quando a etapa começa. */
export function newSteps(entity: Entity): Step[] {
  return FLOWS[entity].map((d) => ({
    key: d.key,
    system: d.system,
    protocol: d.protocol,
    operation: d.operation,
    status: 'pending',
    request: '',
    response: null,
    attempts: [],
  }));
}
