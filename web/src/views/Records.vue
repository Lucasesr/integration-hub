<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import type { Entity, RecordItem, SystemId } from '../../../shared/index';
import { client, tick } from '../store';
import { t, lang } from '../i18n';
import { sysName, SYSTEM_ORDER } from '../components/names';

const entity = ref<Entity>('customer');
const rows = ref<RecordItem[]>([]);
const error = ref('');

async function load() {
  try {
    rows.value = await client.records(entity.value);
    error.value = '';
  } catch {
    error.value = t('error_generic');
  }
}
const cols: SystemId[] = SYSTEM_ORDER;
watch(entity, load);
watch(tick, load);
watch(lang, load);
onMounted(load);
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <h1>{{ t('records_title') }}</h1>
    </div>
    <p class="muted">{{ t('records_lead') }}</p>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" class="seg" :aria-selected="entity === 'customer'" @click="entity = 'customer'">{{ t('entity_customer') }}</button>
      <button type="button" role="tab" class="seg" :aria-selected="entity === 'order'" @click="entity = 'order'">{{ t('entity_order') }}</button>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th scope="col">{{ t('col_record') }}</th>
            <th v-for="c in cols" :key="c" scope="col">{{ sysName(c) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id">
            <th scope="row"><strong>{{ r.label }}</strong><br><code class="small">{{ r.id }}</code></th>
            <td v-for="c in cols" :key="c">
              <code v-if="r.externalIds[c]">{{ r.externalIds[c] }}</code>
              <span v-else class="muted small">{{ t('not_synced') }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
