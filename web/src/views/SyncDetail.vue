<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue';
import type { Sync } from '../../../shared/index';
import { client, tick } from '../store';
import { t, lang } from '../i18n';
import StatusChip from '../components/StatusChip.vue';
import StepTimeline from '../components/StepTimeline.vue';
import { ApiError } from '../api/types';
import { attemptsInRun } from '../attempts';
import { labelOf, loadLabels } from '../records';

const props = defineProps<{ id: string }>();
const sync = ref<Sync | null>(null);
const error = ref('');
const retrying = ref(false);
const isActive = computed(() => !!sync.value && ['queued', 'running', 'retrying'].includes(sync.value.status));
const usedAttempts = computed(() => {
  const failed = sync.value?.steps.find((s) => s.status === 'failed');
  return failed ? attemptsInRun(failed) : 0;
});

async function load() {
  try {
    sync.value = await client.sync(props.id);
    error.value = '';
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 404 ? t('sync_not_found') : t('error_generic');
  }
}

async function retry() {
  if (!sync.value) return;
  retrying.value = true;
  try {
    sync.value = await client.retrySync(sync.value.id);
  } catch {
    error.value = t('error_generic');
  } finally {
    retrying.value = false;
  }
}

watch(tick, () => { if (isActive.value || !sync.value) void load(); });
const title = computed(() => (sync.value ? labelOf(sync.value.recordId) : ''));
watch(() => props.id, load);
watch(lang, load);
onMounted(() => { void loadLabels(); void load(); });
</script>

<template>
  <section class="detail">
    <router-link class="link" to="/syncs">← {{ t('detail_back') }}</router-link>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="sync">
      <header class="detail-head panel">
        <div>
          <p class="eyebrow"><code>{{ sync.id }}</code> · {{ t(`entity_${sync.entity}` as 'entity_order') }}</p>
          <h1>{{ title }}</h1>
          <StatusChip :status="sync.status" />
        </div>
        <div v-if="sync.status === 'failed'" class="retry-box">
          <p class="muted small">{{ t('detail_attempt_budget', { used: usedAttempts }) }}</p>
          <p class="small">{{ t('detail_retry_hint') }}</p>
          <button type="button" class="btn primary" :disabled="retrying" @click="retry">{{ t('detail_retry') }}</button>
        </div>
      </header>
      <StepTimeline :steps="sync.steps" />
    </template>
  </section>
</template>
