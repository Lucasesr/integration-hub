<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { t, lang, setLang, LANGS, PALETTES, paletteName, portfolioHome, portfolioContact, type Lang } from './i18n';
import { palette, setPalette, startPolling, usingMock } from './store';

const home = computed(() => portfolioHome(lang.value));
const contact = computed(() => portfolioContact(lang.value));
const route = useRoute();
const langNames: Record<Lang, string> = { pt: 'PT', en: 'EN', es: 'ES' };
const active = (name: string) => computed(() => route.name === name);
const onOverview = active('overview');
onMounted(() => { startPolling(); });
</script>

<template>
  <div class="app">
    <a class="skip" href="#main">{{ t('nav_overview') }}</a>
    <header class="top">
      <RouterLink to="/" class="brand" :aria-label="t('brand')">
        <svg viewBox="0 0 32 32" aria-hidden="true" class="mark">
          <circle cx="16" cy="16" r="4.5" /><circle cx="5" cy="9" r="2.6" /><circle cx="27" cy="9" r="2.6" /><circle cx="5" cy="23" r="2.6" /><circle cx="27" cy="23" r="2.6" />
          <path d="M7.4 10.4 12.6 14.5M24.6 10.4 19.4 14.5M7.4 21.6 12.6 17.5M24.6 21.6 19.4 17.5" />
        </svg>
        <span class="brand-name">{{ t('brand') }}</span>
      </RouterLink>
      <nav class="nav" :aria-label="t('brand')">
        <RouterLink to="/">{{ t('nav_overview') }}</RouterLink>
        <RouterLink to="/syncs">{{ t('nav_syncs') }}</RouterLink>
        <RouterLink to="/records">{{ t('nav_records') }}</RouterLink>
        <RouterLink to="/start" class="nav-cta">{{ t('nav_start') }}</RouterLink>
      </nav>
      <div class="controls">
        <label class="sel">
          <span class="sr">{{ t('lang_label') }}</span>
          <select :value="lang" class="field small" @change="setLang(($event.target as HTMLSelectElement).value as Lang)">
            <option v-for="l in LANGS" :key="l" :value="l">{{ langNames[l] }}</option>
          </select>
        </label>
        <label class="sel palette-sel">
          <span class="sr">{{ t('palette_label') }}</span>
          <select :value="palette" class="field small" @change="setPalette(($event.target as HTMLSelectElement).value)">
            <option v-for="p in PALETTES" :key="p.id" :value="p.id">{{ paletteName(p.id) }}</option>
          </select>
        </label>
        <a class="back desk" :href="home">{{ t('back_to_portfolio') }}</a>
        <a class="back desk contact" :href="contact">{{ t('want_like_this') }}</a>
      </div>
    </header>
    <p class="demo-line" role="note">
      <span class="demo-tag">{{ usingMock ? t('mode_mock') : t('mode_http') }}</span>
      <span>{{ t('disclaimer') }}</span>
    </p>
    <main id="main" class="main" :class="{ 'is-overview': onOverview }">
      <RouterView v-slot="{ Component }">
        <component :is="Component" />
      </RouterView>
    </main>
    <nav class="tabbar" :aria-label="t('brand')">
      <RouterLink to="/">{{ t('tab_home') }}</RouterLink>
      <RouterLink to="/syncs">{{ t('tab_list') }}</RouterLink>
      <RouterLink to="/records">{{ t('tab_records') }}</RouterLink>
      <RouterLink to="/start">{{ t('tab_send') }}</RouterLink>
    </nav>
    <footer class="foot">
      <p class="muted small">{{ t('footer_note') }}</p>
      <a class="back mob" :href="home">{{ t('back_to_portfolio') }}</a>
      <a class="back mob contact" :href="contact">{{ t('want_like_this') }}</a>
    </footer>
  </div>
</template>
