import { describe, it, expect } from 'vitest';
import fixture from '../../contracts/fixtures/integration-hub.json';
import { MockBackend } from '../src/api/mock-backend';
import { runContractSuite } from '../../test/contract/suite';
import type { Fixture } from '../../shared/index';

// Mock da interface com tempos encolhidos (speed 0.01): mesma suíte que o backend HTTP.
const mock = new MockBackend(fixture as unknown as Fixture, { speed: 0.01, random: () => 0.5 });
runContractSuite('mock da interface', () => ({
  request: (m, p, o) => mock.request(m, p, o),
  reset: async () => { mock.reset(); },
  settle: async () => { await mock.settle(); },
}));
