// Semeia os sistemas simulados com os registros fictícios do fixture (mesmo resultado no mock e no servidor).
import type { KvStore } from './remote';
import type { Fixture } from './types';

export function seedRemotes(fixture: Fixture, kvFor: (system: 'storefront' | 'crm' | 'erp' | 'carrier') => KvStore): void {
  for (const r of fixture.records) {
    const sf = r.externalIds.storefront;
    if (!sf) continue;
    if (r.entity === 'customer') {
      kvFor('storefront').set('storefront:customer', sf, { id: sf, name: r.label });
      if (r.externalIds.crm) kvFor('crm').set('crm:account', sf, { id: r.externalIds.crm, name: r.label });
      if (r.externalIds.erp) kvFor('erp').set('erp:bp', sf, { id: r.externalIds.erp, name: r.label });
    } else {
      kvFor('storefront').set('storefront:order', sf, { id: sf, name: r.label });
      if (r.externalIds.crm) kvFor('crm').set('crm:order', sf, { id: r.externalIds.crm, name: sf });
      if (r.externalIds.erp) { kvFor('erp').set('erp:so', `${sf}#1`, { id: r.externalIds.erp }); kvFor('erp').set('erp:so-count', sf, 1); }
      if (r.externalIds.carrier) kvFor('carrier').set('carrier:shipment', sf, { id: r.externalIds.carrier });
    }
  }
}
