<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue';
import type { FaultMode, RecordItem, Stats, Sync, SystemInfo, SystemId } from '../../../shared/index';
import { client, tick, notice } from '../store';
import { t, lang, fmtNumber, fmtSeconds } from '../i18n';
import { sysName, SYSTEM_ORDER } from '../components/names';
import { attemptsInRun } from '../attempts';
import { labelOf, loadLabels } from '../records';
import StatusChip from '../components/StatusChip.vue';
import Protocol from '../components/Protocol.vue';
import { RouterLink } from 'vue-router';

const systems = ref<SystemInfo[]>([]);
const recent = ref<Sync[]>([]);
const stats = ref<Stats | null>(null);
const orders = ref<RecordItem[]>([]);
const picked = ref('');
const sending = ref(false);
const error = ref('');
const MODES: FaultMode[] = ['none', 'timeout', 'server_error', 'rate_limit'];
const modeKey = { none: 'mode_none', timeout: 'mode_timeout', server_error: 'mode_server_error', rate_limit: 'mode_rate_limit' } as const;
const healthKey = { healthy: 'health_healthy', degraded: 'health_degraded', down: 'health_down' } as const;
const ACTIVE = ['queued', 'running', 'retrying'];

async function load() {
  void loadLabels();
  try {
    const [s, r, st] = await Promise.all([client.systems(), client.syncs({ perPage: 5 }), client.stats()]);
    systems.value = s;
    recent.value = r.data;
    stats.value = st;
    if (!orders.value.length) {
      orders.value = await client.records('order');
      if (!picked.value && orders.value[0]) picked.value = orders.value[0].id;
    }
    error.value = '';
  } catch {
    error.value = t('error_generic');
  }
}

const ordered = computed(() => SYSTEM_ORDER.map((id) => systems.value.find((s) => s.id === id)).filter(Boolean) as SystemInfo[]);

/** Sincronização em foco: a ativa mais recente; sem ativa, a última concluída. */
const focus = computed<Sync | null>(() =>
  recent.value.find((x) => ACTIVE.includes(x.status)) ?? recent.value[0] ?? null);
const focusStep = computed(() => focus.value?.steps.find((x) => x.status === 'running' || x.status === 'retrying')
  ?? focus.value?.steps.find((x) => x.status === 'failed') ?? null);
/** Número da tentativa em curso nesta execução. */
const attempt = computed(() => (focusStep.value ? Math.max(1, attemptsInRun(focusStep.value)) : 0));
const stepFor = (id: SystemId) => focus.value?.steps.find((x) => x.system === id) ?? null;

const summary = computed(() => {
  const s = stats.value;
  if (!s) return '';
  const avg = s.averageDurationMs === null ? '—' : fmtSeconds(s.averageDurationMs);
  return t('summary_line', {
    total: fmtNumber(s.total),
    succeeded: fmtNumber(s.succeeded),
    failed: fmtNumber(s.failed),
    recovered: fmtNumber(s.retriedAndRecovered),
    avg,
  });
});

async function sendOrder() {
  if (!picked.value) return;
  sending.value = true;
  error.value = '';
  try {
    const sync = await client.startSync('order', picked.value, `ui-${crypto.randomUUID()}`);
    notice.value = t('ov_sent', { id: sync.id });
    await load();
  } catch {
    error.value = t('error_generic');
  } finally {
    sending.value = false;
  }
}

async function retryFocus() {
  if (!focus.value) return;
  const sync = focus.value;
  const broken = sync.steps.find((x) => x.status === 'failed')?.system;
  try {
    // Repara antes de repetir: com o sistema ainda fora do ar, a nova execução só falharia outra vez.
    if (broken) await client.setFault(broken, 'none');
    await client.retrySync(sync.id);
    await load();
  } catch {
    error.value = t('error_generic');
  }
}

async function setFault(id: SystemId, mode: FaultMode) {
  try {
    await client.setFault(id, mode);
    await load();
  } catch {
    error.value = t('error_generic');
  }
}

async function breakErp() { await setFault('erp', 'server_error'); notice.value = t('scenario_hint'); }

async function repairAll() {
  for (const s of SYSTEM_ORDER) await client.setFault(s, 'none').catch(() => undefined);
  notice.value = t('demo_reset_done');
  await load();
}

watch(tick, load);
watch(lang, load);
onMounted(load);
</script>

<template>
  <div class="overview">
    <section class="hero">
      <h1>{{ t('overview_title') }}</h1>
      <p class="lead">{{ t('overview_lead') }}</p>
    </section>

    <section class="panel primary-path" :aria-labelledby="'ov-primary'">
      <h2 id="ov-primary">{{ t('ov_primary_title') }}</h2>
      <form class="send-row" @submit.prevent="sendOrder">
        <label class="field-label">
          <span>{{ t('ov_pick') }}</span>
          <select v-model="picked" class="field">
            <option v-for="o in orders" :key="o.id" :value="o.id">{{ o.label }}</option>
          </select>
        </label>
        <button type="submit" class="btn primary" :disabled="sending || !picked">{{ t('ov_send') }}</button>
        <button type="button" class="btn danger" @click="breakErp">{{ t('scenario_break_erp') }}</button>
        <button type="button" class="btn ghost" @click="repairAll">{{ t('scenario_repair_all') }}</button>
      </form>
      <p v-if="notice" class="notice" role="status">{{ notice }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div v-if="focus" class="live" :data-status="focus.status">
        <div class="live-head">
          <div>
            <p class="eyebrow"><code>{{ focus.id }}</code> · {{ labelOf(focus.recordId) }}</p>
            <StatusChip :status="focus.status" />
          </div>
          <p v-if="focusStep" class="small">
            <strong>{{ t('ov_current') }}:</strong> {{ sysName(focusStep.system) }} · <code>{{ focusStep.operation }}</code>
            <span v-if="focusStep.status !== 'failed'"> · {{ t('ov_attempt_of', { n: attempt }) }}</span>
          </p>
          <button v-if="focus.status === 'failed'" type="button" class="btn primary" @click="retryFocus">{{ t('ov_recover') }}</button>
        </div>
      </div>
      <p v-else class="muted">{{ t('ov_none') }}</p>

      <ol class="rail" :class="{ 'is-live': !!focusStep }" :aria-label="t('pipeline_label')">
        <li
          v-for="s in ordered"
          :key="s.id"
          class="station"
          :class="{ 'is-live': focusStep?.system === s.id, 'is-down': s.health === 'down' }"
          :data-system="s.id"
          :data-step-status="stepFor(s.id)?.status ?? 'none'"
        >
          <div class="st-top">
            <Protocol :protocol="s.protocol" />
            <span class="health" :data-health="s.health">{{ t(healthKey[s.health]) }}</span>
          </div>
          <h2>{{ sysName(s.id) }}</h2>
          <p class="latency">{{ fmtNumber(s.latencyMs) }} {{ t('ms') }} <span class="muted">{{ t('latency') }}</span></p>
          <StatusChip v-if="stepFor(s.id)" :status="stepFor(s.id)!.status" kind="step" />
          <p v-else-if="s.id === 'carrier' && focus?.entity === 'customer'" class="na small" data-na>{{ t('ov_carrier_na') }}</p>
        </li>
      </ol>
    </section>

    <details class="faults-box">
      <summary>{{ t('ov_faults') }}</summary>
      <ul class="fault-list">
        <li v-for="s in ordered" :key="s.id" :data-system="s.id">
          <span class="fault-name">{{ sysName(s.id) }}</span>
          <div class="faults" role="group" :aria-label="`${t('fault_label')}: ${sysName(s.id)}`">
            <button
              v-for="m in MODES"
              :key="m"
              type="button"
              class="seg"
              :aria-pressed="s.fault === m"
              :data-mode="m"
              @click="setFault(s.id, m)"
            >{{ t(modeKey[m]) }}</button>
          </div>
        </li>
      </ul>
    </details>

    <p class="muted small">{{ t('scenario_hint') }}</p>
    <p v-if="stats" class="summary">{{ summary }}</p>

    <section class="recent">
      <div class="section-head">
        <h2>{{ t('recent_title') }}</h2>
        <RouterLink to="/syncs" class="link">{{ t('view_all') }}</RouterLink>
      </div>
      <ul class="rows">
        <li v-for="s in recent" :key="s.id">
          <RouterLink :to="`/syncs/${s.id}`" class="row-link">
            <code>{{ s.id }}</code>
            <span class="row-sub">{{ t(`entity_${s.entity}` as 'entity_order') }} · {{ labelOf(s.recordId) }}</span>
            <StatusChip :status="s.status" />
          </RouterLink>
        </li>
      </ul>
    </section>
  </div>
</template>
