import { afterAll } from 'vitest';
import { bootStack, httpApi, type Stack } from './stack';
import { runContractSuite } from '../../test/contract/suite';

let stack: Stack | null = null;
const getStack = async () => (stack ??= await bootStack());
afterAll(async () => { if (stack) await stack.close(); });

// Backend HTTP real (4 simuladores + API) em portas efêmeras.
runContractSuite('backend HTTP', () => {
  const s = stack!;
  return httpApi(s.baseUrl, s.hub);
});

// Inicialização síncrona do contrato: garante a pilha antes dos testes.
import { beforeAll } from 'vitest';
beforeAll(async () => { await getStack(); });
