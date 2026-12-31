<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import type { Entity, RecordItem } from '../../../shared/index';
import { client } from '../store';
import { t, lang } from '../i18n';
import { ApiError } from '../api/types';

const router = useRouter();
const entity = ref<Entity>('customer');
const records = ref<RecordItem[]>([]);
const recordId = ref('');
const error = ref('');
const busy = ref(false);
const created = ref<string | null>(null);

async function loadRecords() {
  records.value = await client.records(entity.value);
  recordId.value = records.value[0]?.id ?? '';
}
const selected = computed(() => records.value.find((r) => r.id === recordId.value));

async function submit() {
  if (!recordId.value) return;
  busy.value = true;
  error.value = '';
  try {
    // Chave nova por envio; reenviar o mesmo formulário com a mesma chave devolveria a mesma sincronização.
    const key = `ui-${crypto.randomUUID()}`;
    const sync = await client.startSync(entity.value, recordId.value, key);
    created.value = sync.id;
    await router.push(`/syncs/${sync.id}`);
  } catch (e) {
    error.value = e instanceof ApiError && e.status === 404 ? t('error_generic') : t('error_generic');
  } finally {
    busy.value = false;
  }
}

watch(entity, loadRecords);
watch(lang, () => undefined);
onMounted(loadRecords);
</script>

<template>
  <section class="panel narrow">
    <h1>{{ t('start_title') }}</h1>
    <p class="muted">{{ t('start_lead') }}</p>
    <form class="form" @submit.prevent="submit">
      <fieldset class="fieldset">
        <legend>{{ t('start_entity') }}</legend>
        <div class="tabs">
          <label class="seg" :data-on="entity === 'customer'"><input v-model="entity" type="radio" value="customer" class="sr" />{{ t('entity_customer') }}</label>
          <label class="seg" :data-on="entity === 'order'"><input v-model="entity" type="radio" value="order" class="sr" />{{ t('entity_order') }}</label>
        </div>
      </fieldset>
      <label class="stack">
        <span>{{ t('start_record') }}</span>
        <select v-model="recordId" class="field">
          <option v-for="r in records" :key="r.id" :value="r.id">{{ r.label }}</option>
        </select>
      </label>
      <p v-if="selected" class="muted small">
        <code>{{ selected.externalIds.storefront }}</code>
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" class="btn primary" :disabled="busy || !recordId">{{ t('start_submit') }}</button>
    </form>
    <p v-if="created" class="notice" role="status">{{ t('start_started') }} · {{ created }}</p>
  </section>
</template>
