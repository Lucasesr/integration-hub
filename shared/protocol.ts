// Construtores de mensagens no formato de cada protocolo. Usados para exibir a requisição
// e pelos conectores reais do servidor, para que os textos sejam idênticos.

/** Literal SOQL entre aspas simples, com `\` e `'` escapados. Caracteres de controle são recusados. */
export function soqlLiteral(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('SOQL: caractere de controle no literal');
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export function soqlFindAccount(storefrontId: string): string {
  return `SELECT Id, Name FROM Account WHERE Storefront_Id__c = ${soqlLiteral(storefrontId)} LIMIT 1`;
}

export function soqlFindOrder(storefrontOrderId: string): string {
  return `SELECT Id, Name FROM Order WHERE Storefront_Order_Id__c = ${soqlLiteral(storefrontOrderId)} LIMIT 1`;
}

export function restRequest(path: string): string {
  return `GET ${path} HTTP/1.1\nAccept: application/json`;
}

export function odataPost(servicePath: string, entitySet: string, body: Record<string, unknown>): string {
  return `POST ${servicePath}/${entitySet}\n${JSON.stringify(body, null, 2)}`;
}

/** Escapa texto para conteúdo XML e atributos. */
export function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function soapCreateShipment(reference: string): string {
  return [
    '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">',
    '  <soap:Body>',
    `    <CreateShipment><Reference>${xmlEscape(reference)}</Reference></CreateShipment>`,
    '  </soap:Body>',
    '</soap:Envelope>',
  ].join('\n');
}
