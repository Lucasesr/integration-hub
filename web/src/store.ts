// Estado compartilhado: cliente (mock ou HTTP), paleta e um pulso de atualização para o polling.
import { ref } from 'vue';
import fixture from '../../contracts/fixtures/integration-hub.json';
import { createClient, type Client } from './api/client';
import { HttpTransport } from './api/http';
import { MockBackend } from './api/mock-backend';
import type { Fixture } from '../../shared/index';
import { PALETTE_IDS } from './i18n';

const adapter = (import.meta.env.VITE_ADAPTER as string | undefined) ?? 'mock';
const apiBase = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://127.0.0.1:4710';

export const usingMock = adapter !== 'http';
export const mockBackend = new MockBackend(fixture as unknown as Fixture, { speed: 1 });
export const client: Client = createClient(usingMock ? mockBackend : new HttpTransport(apiBase + '/'));

/** Pulso de atualização: as telas recarregam quando muda. HTTP consulta a cada segundo; o mock, a cada meio segundo. */
export const tick = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;
export function startPolling(): void {
  if (timer) return;
  timer = setInterval(() => { if (!document.hidden) tick.value++; }, usingMock ? 500 : 1000);
}

export const palette = ref<string>(document.documentElement.dataset.palette ?? 'navy-gold');
export function setPalette(p: string): void {
  if (!PALETTE_IDS.includes(p)) return;
  palette.value = p;
  document.documentElement.dataset.palette = p;
  try { localStorage.setItem('portfolio:palette', p); } catch { /* armazenamento indisponível */ }
}

export const notice = ref<string>('');
