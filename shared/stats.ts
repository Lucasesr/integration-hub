// Estatísticas do painel. Mesma regra no servidor e no mock.
import type { Stats, Sync } from './types';

export function computeStats(syncs: Sync[]): Stats {
  let succeeded = 0, failed = 0, inProgress = 0, recovered = 0, sum = 0, n = 0;
  for (const s of syncs) {
    if (s.status === 'succeeded') succeeded++;
    else if (s.status === 'failed') failed++;
    else inProgress++;
    if (s.status !== 'succeeded' && s.status !== 'failed') continue;
    if (s.finishedAt) { sum += Date.parse(s.finishedAt) - Date.parse(s.createdAt); n++; }
    if (s.status === 'succeeded' && s.steps.some((st) => st.attempts.some((a) => a.outcome !== 'success'))) recovered++;
  }
  return { total: syncs.length, succeeded, failed, inProgress, retriedAndRecovered: recovered, averageDurationMs: n ? Math.round(sum / n) : null };
}
