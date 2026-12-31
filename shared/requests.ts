// Pré-visualização da requisição de cada etapa (antes de rodar). Quando a etapa roda, o texto real
// enviado substitui este (ver CallResult.request no motor).
import type { RecordItem, Step } from './types';
import * as m from './messages';
import { restRequest, soapCreateShipment } from './protocol';

export function prepareRequest(step: Step, record: RecordItem): string {
  const sf = record.externalIds.storefront ?? '';
  switch (step.key) {
    case 'read-storefront':
      return restRequest(record.entity === 'customer' ? `/customers/${sf}` : `/orders/${sf}`);
    case 'upsert-crm':
      return m.joinMessages([m.crmQuery('Account', sf), m.crmUpsert('Account', sf, { Name: record.label })]);
    case 'upsert-crm-order':
      return m.joinMessages([m.crmQuery('Order', sf), m.crmUpsert('Order', sf, { Name: record.label })]);
    case 'upsert-erp':
      return m.joinMessages([m.bpFind(sf), m.bpCreate(record.label, sf)]);
    case 'create-erp-order':
      return m.joinMessages([m.soFind(sf), m.soCreate(sf)]);
    case 'request-shipment':
      return soapCreateShipment(sf);
    default:
      throw new Error(`etapa desconhecida: ${step.key}`);
  }
}
