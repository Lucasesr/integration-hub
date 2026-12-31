// Tentativas da execução atual, a partir do que a API publica (o orçamento interno do motor não sai dela).
// Uma execução termina com 4 tentativas ou com uma recusa definitiva; o que vier depois é outra execução.
import type { Step } from '../../shared/index';

export const MAX_ATTEMPTS = 4;

export function attemptsInRun(step: Pick<Step, 'status' | 'attempts'>): number {
  let n = 0;
  let closed = false;
  for (const a of step.attempts) {
    if (closed) { n = 0; closed = false; }
    n++;
    closed = n === MAX_ATTEMPTS || a.outcome === 'rejected';
  }
  // Execução anterior encerrada e a etapa voltou a andar: a nova ainda não tem tentativas.
  if (closed && step.status !== 'failed' && step.status !== 'succeeded') n = 0;
  return step.status === 'running' ? n + 1 : n;
}
