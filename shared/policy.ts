// Política de retry: 4 tentativas por execução, backoff exponencial com jitter,
// Retry-After respeitado em rate_limit. Função pura: aleatoriedade vem de fora.
export interface Timing {
  maxAttempts: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

export const PRODUCTION_TIMING: Timing = { maxAttempts: 4, baseBackoffMs: 500, maxBackoffMs: 8000 };

/** `retryIndex` começa em 1 (primeira nova tentativa). Jitter "igual": metade fixa + metade aleatória. */
export function backoffDelay(t: Timing, retryIndex: number, random: number, retryAfterMs?: number): number {
  const exp = Math.min(t.maxBackoffMs, t.baseBackoffMs * 2 ** (retryIndex - 1));
  const jittered = exp / 2 + random * (exp / 2);
  return Math.round(retryAfterMs !== undefined ? Math.max(jittered, retryAfterMs) : jittered);
}

/** Erro transitório: pode tentar de novo. `rejected` é definitivo. */
export function isRetryable(outcome: string): boolean {
  return outcome === 'timeout' || outcome === 'server_error' || outcome === 'rate_limit';
}

export const RETRY_AFTER_MAX_MS = 60_000;

/**
 * Retry-After aceita segundos ou data HTTP (RFC 9110). Valor inválido devolve undefined (vale o backoff).
 * O resultado é limitado a 60 s, para que um servidor não prenda a sincronização por horas.
 */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | undefined {
  if (value === null || value === undefined) return undefined;
  const v = value.trim();
  let ms: number | undefined;
  if (/^\d+$/.test(v)) ms = Number(v) * 1000;
  else {
    const when = Date.parse(v);
    if (!Number.isNaN(when)) ms = Math.max(0, when - nowMs);
  }
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  return Math.min(ms, RETRY_AFTER_MAX_MS);
}
