import { createApp } from 'vue';
import '../../packages/tokens/palettes.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import './styles/app.css';
import App from './App.vue';
import { router } from './router';
import { palette } from './store';

// Paleta salva (?palette= já foi resolvida pelo bootstrap inline no <head>).
void palette;
createApp(App).use(router).mount('#app');
