<script setup lang="ts">
import { t } from '../i18n';
</script>
<template>
  <section class="panel center">
    <h1>{{ t('not_found_title') }}</h1>
    <router-link class="btn" to="/">{{ t('not_found_back') }}</router-link>
  </section>
</template>
