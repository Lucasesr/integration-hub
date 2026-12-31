<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Step } from '../../../shared/index';
import { t, fmtNumber } from '../i18n';
import StatusChip from './StatusChip.vue';
import Protocol from './Protocol.vue';
import Code from './Code.vue';
import { sysName } from './names';

const props = defineProps<{ steps: Step[] }>();

/** Etapa em foco: a que está rodando, senão a que falhou. Ela abre sozinha; as demais ficam recolhidas. */
const focusKey = computed(() =>
  props.steps.find((s) => s.status === 'running' || s.status === 'retrying')?.key
  ?? props.steps.find((s) => s.status === 'failed')?.key
  ?? null);

const open = ref<Record<string, boolean>>({});
watch(focusKey, (k) => { if (k) open.value[k] = true; }, { immediate: true });
const isOpen = (s: Step) => open.value[s.key] ?? s.key === focusKey.value;
const toggle = (s: Step) => { open.value[s.key] = !isOpen(s); };
</script>
<template>
  <ol class="timeline">
    <li v-for="(s, i) in steps" :key="s.key" class="tl-step" :data-status="s.status" :data-system="s.system">
      <span class="tl-index" aria-hidden="true">{{ i + 1 }}</span>
      <div class="tl-card" :class="{ 'is-focus': s.key === focusKey }">
        <header class="tl-head">
          <div>
            <strong>{{ sysName(s.system) }}</strong>
            <Protocol :protocol="s.protocol" />
            <p class="op">{{ s.operation }}</p>
          </div>
          <StatusChip :status="s.status" kind="step" />
        </header>
        <div class="attempts" :aria-label="t('detail_attempts')">
          <span v-for="a in s.attempts" :key="a.number" class="pip" :data-outcome="a.outcome" :title="`${a.number}: ${a.outcome}`">{{ a.number }}</span>
          <span v-if="!s.attempts.length" class="muted">{{ t('no_attempts') }}</span>
        </div>
        <button type="button" class="link" :aria-expanded="isOpen(s)" :aria-controls="`d-${s.key}`" @click="toggle(s)">
          {{ isOpen(s) ? '−' : '+' }} {{ t('detail_request') }} · {{ t('detail_response') }}
        </button>
        <div v-show="isOpen(s)" :id="`d-${s.key}`" class="proto-panels">
          <div>
            <h4>{{ t('detail_request') }}</h4>
            <pre class="code" tabindex="0"><Code :text="s.request || '—'" :protocol="s.protocol" /></pre>
          </div>
          <div>
            <h4>{{ t('detail_response') }}</h4>
            <pre class="code" tabindex="0"><Code v-if="s.response" :text="s.response" :protocol="s.protocol" /><template v-else>{{ t('detail_no_response') }}</template></pre>
          </div>
          <table v-if="s.attempts.length" class="attempt-table">
            <thead><tr><th>{{ t('attempt_number') }}</th><th>{{ t('attempt_outcome') }}</th><th>{{ t('attempt_http') }}</th><th>{{ t('attempt_duration') }}</th></tr></thead>
            <tbody>
              <tr v-for="a in s.attempts" :key="a.number">
                <td>{{ a.number }}</td>
                <td>{{ t(`outcome_${a.outcome}` as never) }}</td>
                <td>{{ a.httpStatus ?? '—' }}</td>
                <td>{{ fmtNumber(a.durationMs) }} {{ t('ms') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </li>
  </ol>
</template>
