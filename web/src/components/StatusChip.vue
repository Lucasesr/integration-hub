<script setup lang="ts">
import { computed } from 'vue';
import { t, type MessageKey } from '../i18n';
const props = defineProps<{ status: string; kind?: 'sync' | 'step' }>();
const label = computed(() => t(`${props.kind === 'step' ? 'step' : 'status'}_${props.status}` as MessageKey));
</script>
<template>
  <span class="chip" :data-status="status">
    <span class="dot" aria-hidden="true" />{{ label }}
  </span>
</template>
