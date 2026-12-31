<script setup lang="ts">
defineProps<{ protocol: string; label?: string }>();
</script>
<template>
  <code class="proto" :data-protocol="protocol" :aria-label="label ?? protocol">{{ protocol }}</code>
</template>
