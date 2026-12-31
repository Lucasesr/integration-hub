// Contrato de transporte: a interface fala só com este objeto, com HTTP ou com o mock.
export interface ApiResponse { status: number; body: unknown; headers: Record<string, string> }
export interface Transport {
  request(method: 'GET' | 'POST' | 'PUT', path: string, opts?: { body?: unknown; headers?: Record<string, string> }): Promise<ApiResponse>;
}
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
