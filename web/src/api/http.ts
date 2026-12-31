// Transporte HTTP (backend real). Sem retry próprio: a interface só faz polling com intervalo fixo.
import type { ApiResponse, Transport } from './types';

export class HttpTransport implements Transport {
  constructor(private readonly base: string) {}
  async request(method: 'GET' | 'POST' | 'PUT', path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<ApiResponse> {
    const res = await fetch(this.base.replace(/\/$/, '') + path, {
      method,
      headers: { ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers ?? {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { title: 'Resposta inválida', code: 'bad_response' }; }
    return { status: res.status, body, headers };
  }
}
