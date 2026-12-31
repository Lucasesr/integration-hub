import { describe } from 'vitest';
import { runContractSuite } from '../../test/contract/suite';
import { httpApi } from './stack';

// Mesma suíte contra a API já em execução (ex.: docker compose). Só roda com HUB_LIVE_URL.
const live = process.env.HUB_LIVE_URL;
describe.skipIf(!live)('backend ao vivo', () => {
  const api = httpApi(live ?? '', { idle: async () => undefined } as never);
  api.settle = async () => { await new Promise((r) => setTimeout(r, 4000)); };
  runContractSuite('compose ao vivo', () => api);
});
