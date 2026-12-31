<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import type { Sync } from '../../../shared/index';
import { client, tick } from '../store';
import { t, lang, fmtDateTime } from '../i18n';
import StatusChip from '../components/StatusChip.vue';
import { labelOf, loadLabels } from '../records';

const status = ref('');
const entity = ref('');
const page = ref(1);
const perPage = 10;
const rows = ref<Sync[]>([]);

const total = ref(0);
const error = ref('');
const STATUSES = ['queued', 'running', 'retrying', 'succeeded', 'failed'] as const;

async function load() {
  void loadLabels();
  try {
    const r = await client.syncs({ status: status.value || undefined, entity: entity.value || undefined, page: page.value, perPage });
    rows.value = r.data;
    total.value = r.meta.total;
    error.value = '';
  } catch {
    error.value = t('error_generic');
  }
}

const pages = () => Math.max(1, Math.ceil(total.value / perPage));
const stepsDone = (s: Sync) => `${s.steps.filter((x) => x.status === 'succeeded').length}/${s.steps.length}`;
const when = fmtDateTime;

watch([status, entity], () => { page.value = 1; void load(); });
watch(page, load);
watch(tick, load);
watch(lang, load);
onMounted(() => { void loadLabels(); void load(); });
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <h1>{{ t('syncs_title') }}</h1>
    </div>
    <div class="filters">
      <label>
        <span>{{ t('filter_status') }}</span>
        <select v-model="status" class="field">
          <option value="">{{ t('filter_all') }}</option>
          <option v-for="s in STATUSES" :key="s" :value="s">{{ t(`status_${s}` as 'status_queued') }}</option>
        </select>
      </label>
      <label>
        <span>{{ t('filter_entity') }}</span>
        <select v-model="entity" class="field">
          <option value="">{{ t('filter_all') }}</option>
          <option value="customer">{{ t('entity_customer') }}</option>
          <option value="order">{{ t('entity_order') }}</option>
        </select>
      </label>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!rows.length && !error" class="muted">{{ t('empty_syncs') }}</p>
    <div class="table-wrap">
      <table class="table" v-if="rows.length">
        <thead>
          <tr><th scope="col">{{ t('col_id') }}</th><th scope="col">{{ t('col_record') }}</th><th scope="col">{{ t('col_status') }}</th><th scope="col">{{ t('col_steps') }}</th><th scope="col">{{ t('col_created') }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="s in rows" :key="s.id">
            <td><RouterLink class="link" :to="`/syncs/${s.id}`"><code>{{ s.id }}</code></RouterLink></td>
            <td>{{ t(`entity_${s.entity}` as 'entity_order') }} · {{ labelOf(s.recordId) }}</td>
            <td><StatusChip :status="s.status" /></td>
            <td>{{ stepsDone(s) }}</td>
            <td>{{ when(s.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <nav class="pager" aria-label="Paginação">
      <button type="button" class="btn ghost" :disabled="page <= 1" @click="page--">{{ t('prev_page') }}</button>
      <span>{{ t('page_info', { page, pages: pages() }) }}</span>
      <button type="button" class="btn ghost" :disabled="page >= pages()" @click="page++">{{ t('next_page') }}</button>
    </nav>
  </section>
</template>
