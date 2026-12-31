import { describe, expect, it } from 'vitest';
import type { Attempt, Step } from '../../shared/index';
import { attemptsInRun } from '../src/attempts';

const list = (...outcomes: Attempt['outcome'][]): Attempt[] =>
  outcomes.map((outcome, i) => ({ number: i + 1, startedAt: '2026-12-24T00:00:00Z', durationMs: 1, outcome, httpStatus: null, error: null }));
const count = (status: Step['status'], ...o: Attempt['outcome'][]) => attemptsInRun({ status, attempts: list(...o) });
const E = 'server_error' as const;

describe('tentativas da execução atual', () => {
  it('primeira execução', () => {
    expect(count('running')).toBe(1);
    expect(count('retrying', E, E)).toBe(2);
    expect(count('running', E, E)).toBe(3);
    expect(count('failed', E, E, E, E)).toBe(4);
  });
  it('depois de repetir, a contagem recomeça e nunca passa de 4', () => {
    expect(count('running', E, E, E, E)).toBe(1);
    expect(count('retrying', E, E, E, E, E)).toBe(1);
    expect(count('failed', E, E, E, E, E, E, E, E)).toBe(4);
  });
  it('recusa definitiva encerra a execução antes das 4', () => {
    expect(count('failed', E, 'rejected')).toBe(2);
    expect(count('running', E, 'rejected')).toBe(1);
  });
});
