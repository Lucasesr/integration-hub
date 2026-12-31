// Rótulos dos registros (PED-…, nome do cliente) para mostrar em todas as listas, em vez do id interno.
import { ref } from 'vue';
import type { Entity, RecordItem } from '../../shared/index';
import { client } from './store';

export const labels = ref<Record<string, string>>({});

export async function loadLabels(): Promise<void> {
  const entities: Entity[] = ['customer', 'order'];
  const all = await Promise.all(entities.map((e) => client.records(e).catch(() => [] as RecordItem[])));
  const next: Record<string, string> = {};
  for (const list of all) for (const r of list) next[r.id] = r.label;
  labels.value = next;
}

export const labelOf = (recordId: string): string => labels.value[recordId] ?? recordId;
