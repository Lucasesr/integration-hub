// Tipos do contrato contracts/integration-hub.yaml (usados pelo servidor e pela interface).
// Campos internos (budgetStart) não saem da API: toPublicSync() os remove.
export type SystemId = 'storefront' | 'crm' | 'erp' | 'carrier';
export type Protocol = 'REST' | 'SOQL' | 'ODATA' | 'SOAP';
export type FaultMode = 'none' | 'timeout' | 'server_error' | 'rate_limit';
export type Entity = 'customer' | 'order';
export type SyncStatus = 'queued' | 'running' | 'retrying' | 'succeeded' | 'failed';
export type StepStatus = 'pending' | 'running' | 'retrying' | 'succeeded' | 'failed';
export type Outcome = 'success' | 'timeout' | 'server_error' | 'rate_limit' | 'rejected';
export type Health = 'healthy' | 'degraded' | 'down';

export interface Attempt {
  number: number;
  startedAt: string;
  durationMs: number;
  outcome: Outcome;
  httpStatus: number | null;
  error: string | null;
}

export interface Step {
  key: string;
  system: SystemId;
  protocol: Protocol;
  operation: string;
  status: StepStatus;
  request: string;
  response: string | null;
  attempts: Attempt[];
  /** Interno: índice em attempts onde começa o orçamento de 4 tentativas da execução atual. */
  budgetStart?: number;
}

export interface Sync {
  id: string;
  entity: Entity;
  recordId: string;
  status: SyncStatus;
  createdAt: string;
  finishedAt: string | null;
  steps: Step[];
}

export interface RecordItem {
  id: string;
  entity: Entity;
  label: string;
  updatedAt: string;
  externalIds: Record<SystemId, string | null>;
}

export interface SystemInfo {
  id: SystemId;
  name: string;
  protocol: Protocol;
  health: Health;
  fault: FaultMode;
  latencyMs: number;
}

export interface Stats {
  total: number;
  succeeded: number;
  failed: number;
  inProgress: number;
  retriedAndRecovered: number;
  averageDurationMs: number | null;
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: Record<string, string[]>;
}

export interface Fixture {
  systems: SystemInfo[];
  records: RecordItem[];
  syncs: Sync[];
  flows: Record<Entity, [string, SystemId, string][]>;
}

/** Remove campos internos antes de devolver um sync pela API ou pela interface. */
export function toPublicSync(sync: Sync): Sync {
  return {
    ...sync,
    steps: sync.steps.map(({ budgetStart: _b, ...step }) => ({ ...step, attempts: [...step.attempts] })),
  };
}
