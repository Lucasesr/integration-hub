// Mensagens exatas enviadas aos sistemas. O conector (servidor) e o mock montam tudo por aqui,
// então a requisição mostrada na interface é a mesma que foi enviada.
import { soqlLiteral } from './protocol';

export const BP_PATH = '/sap/opu/odata/sap/API_BUSINESS_PARTNER';
export const SO_PATH = '/sap/opu/odata/sap/API_SALES_ORDER_SRV';
export const CRM_API = '/services/data/v60.0';

export const crmQuery = (object: 'Account' | 'Order', storefrontId: string): string =>
  object === 'Account'
    ? `SELECT Id, Name FROM Account WHERE Storefront_Id__c = ${soqlLiteral(storefrontId)} LIMIT 1`
    : `SELECT Id, AccountId FROM Order WHERE Storefront_Id__c = ${soqlLiteral(storefrontId)} LIMIT 1`;

/** Upsert por external id: sempre enviado, para que dados alterados cheguem ao CRM. */
export const crmUpsert = (object: 'Account' | 'Order', storefrontId: string, body: Record<string, unknown>): string =>
  `PATCH ${CRM_API}/sobjects/${object}/Storefront_Id__c/${storefrontId}\n${JSON.stringify(body, null, 2)}`;

/** Literal OData entre aspas simples, com `'` dobrado. Todo valor em filtro ou chave passa por aqui. */
export const odataLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;
export const odataEq = (field: string, value: string): string => `${field} eq ${odataLiteral(value)}`;
export const odataFilter = (field: string, value: string): string => `$filter=${odataEq(field, value)}`;

export const bpFind = (storefrontId: string): string => `GET ${BP_PATH}/A_BusinessPartner?${odataFilter('BusinessPartnerIDByExtSystem', storefrontId)}`;
export const bpCreate = (name: string, storefrontId: string): string =>
  `POST ${BP_PATH}/A_BusinessPartner\n${JSON.stringify({ BusinessPartnerCategory: '2', OrganizationBPName1: name, BusinessPartnerIDByExtSystem: storefrontId }, null, 2)}`;
export const bpUpdate = (id: string, name: string, storefrontId: string): string =>
  `PATCH ${BP_PATH}/A_BusinessPartner(${odataLiteral(id)})\n${JSON.stringify({ OrganizationBPName1: name, BusinessPartnerIDByExtSystem: storefrontId }, null, 2)}`;

export const soFind = (purchaseOrderRef: string): string => `GET ${SO_PATH}/A_SalesOrder?${odataFilter('PurchaseOrderByCustomer', purchaseOrderRef)}`;
export const soCreate = (purchaseOrderRef: string): string =>
  `POST ${SO_PATH}/A_SalesOrder\n${JSON.stringify({ SalesOrderType: 'OR', PurchaseOrderByCustomer: purchaseOrderRef }, null, 2)}`;

/** Junta as mensagens enviadas numa etapa, na ordem em que saíram. */
export const joinMessages = (msgs: string[]): string => msgs.join('\n\n');
