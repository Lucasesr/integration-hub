// Motor de sincronização puro: não conhece HTTP, banco nem relógio real.
// Servidor e mock da interface usam as mesmas regras; só as portas mudam.
import { backoffDelay, isRetryable, PRODUCTION_TIMING, type Timing } from './policy';
import type { Outcome, Step, Sync } from './types';

/** Resultado de uma tentativa. `request` é o que foi enviado; `body` é a resposta real (aparada), inclusive de erro. */
export type CallResult =
  | { ok: true; id: string; status: number; body: string; request: string }
  | { ok: false; outcome: Exclude<Outcome, 'success'>; httpStatus: number | null; error: string; retryAfterMs?: number; body?: string; request: string };

export interface EnginePorts {
  /** Monta o texto da mensagem no formato do protocolo e grava em step.request. */
  prepare(sync: Sync, step: Step): string;
  /** Uma tentativa, com timeout aplicado pela porta. */
  call(sync: Sync, step: Step, attemptNumber: number): Promise<CallResult>;
  /** Chamado quando a etapa conclui: grava o id externo do registro. */
  onSucceeded(sync: Sync, step: Step, id: string): void;
  persist(sync: Sync): void | Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  random(): number;
}

/**
 * Executa as etapas pendentes na ordem canônica. Etapas concluídas nunca são repetidas,
 * então a mesma função retoma uma sincronização depois de restart ou de um retry manual.
 * Cada execução tem orçamento de `timing.maxAttempts` tentativas (attempts continua numerando).
 */
export async function runSync(sync: Sync, ports: EnginePorts, timing: Timing = PRODUCTION_TIMING): Promise<void> {
  const iso = (ms: number) => new Date(ms).toISOString();
  if (sync.status === 'queued') sync.status = 'running';
  await ports.persist(sync);

  for (const step of sync.steps) {
    if (step.status === 'succeeded') continue;
    if (step.budgetStart === undefined) step.budgetStart = step.attempts.length;
    step.request = ports.prepare(sync, step);
    step.status = 'running';
    sync.status = 'running';
    await ports.persist(sync);

    for (;;) {
      const used = step.attempts.length - step.budgetStart;
      const started = ports.now();
      let result: CallResult;
      try {
        result = await ports.call(sync, step, step.attempts.length + 1);
      } catch {
        // Última barreira: exceção inesperada conta como tentativa retentável. Nunca gira sem orçamento.
        result = { ok: false, outcome: 'server_error', httpStatus: null, error: 'Erro inesperado no motor', request: step.request };
      }
      const durationMs = Math.max(0, ports.now() - started);
      if (result.request) step.request = result.request;

      if (result.ok) {
        step.attempts.push({ number: step.attempts.length + 1, startedAt: iso(started), durationMs, outcome: 'success', httpStatus: result.status, error: null });
        step.status = 'succeeded';
        step.response = result.body;
        ports.onSucceeded(sync, step, result.id);
        await ports.persist(sync);
        break;
      }

      step.attempts.push({
        number: step.attempts.length + 1,
        startedAt: iso(started),
        durationMs,
        outcome: result.outcome,
        httpStatus: result.httpStatus,
        error: result.error,
      });
      step.response = result.body ?? null;   // guarda a última resposta de erro
      const exhausted = used + 1 >= timing.maxAttempts;
      if (!isRetryable(result.outcome) || exhausted) {
        step.status = 'failed';
        sync.status = 'failed';
        sync.finishedAt = iso(ports.now());
        await ports.persist(sync);
        return;
      }

      const retryIndex = used + 1;
      const delay = backoffDelay(timing, retryIndex, ports.random(), result.retryAfterMs);
      step.status = 'retrying';
      sync.status = 'retrying';
      await ports.persist(sync);
      await ports.sleep(delay);
      step.status = 'running';
      sync.status = 'running';
      await ports.persist(sync);
    }
  }

  sync.status = 'succeeded';
  sync.finishedAt = iso(ports.now());
  await ports.persist(sync);
}

/** Prepara um retry manual: só a etapa que falhou volta a executar, com orçamento novo. */
export function prepareRetry(sync: Sync): void {
  const failed = sync.steps.find((s) => s.status === 'failed');
  if (!failed) throw new Error('sem etapa falha');
  failed.status = 'pending';
  failed.budgetStart = failed.attempts.length;
  sync.status = 'queued';
  sync.finishedAt = null;
}
