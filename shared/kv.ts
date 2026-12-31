// Estado em memória de um sistema simulado (mock e testes). Sem dependências de Node.
import type { KvStore } from './remote';

/** Memória em processo, usada pelo modo de teste do mock. */
export class MemoryKv implements KvStore {
  private readonly m = new Map<string, string>();
  get(kind: string, key: string): unknown | undefined {
    const v = this.m.get(`${kind}\u0000${key}`);
    return v === undefined ? undefined : JSON.parse(v);
  }
  set(kind: string, key: string, value: unknown): void {
    this.m.set(`${kind}\u0000${key}`, JSON.stringify(value));
  }
}
