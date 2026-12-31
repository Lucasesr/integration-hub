import { createRouter, createWebHashHistory } from 'vue-router';
import Overview from './views/Overview.vue';
import Syncs from './views/Syncs.vue';
import SyncDetail from './views/SyncDetail.vue';
import Records from './views/Records.vue';
import StartSync from './views/StartSync.vue';
import NotFound from './views/NotFound.vue';

// Hash routing: recarregar uma rota interna funciona em hospedagem estática sem reescrita.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/syncs', name: 'syncs', component: Syncs },
    { path: '/syncs/:id', name: 'sync', component: SyncDetail, props: true },
    { path: '/records', name: 'records', component: Records },
    { path: '/start', name: 'start', component: StartSync },
    { path: '/:pathMatch(.*)*', name: 'notfound', component: NotFound },
  ],
});
