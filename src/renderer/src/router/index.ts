import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/publish' },
    { path: '/anibt-web-account', name: 'anibt-web-account', meta: { anibtOnly: true }, component: () => import('../views/AnibtWebAccountView.vue') },
    { path: '/anibt-dashboard', name: 'anibt-dashboard', meta: { anibtOnly: true }, component: () => import('../views/AnibtDashboardView.vue') },
    { path: '/publish', name: 'publish', component: () => import('../views/PublishView.vue') },
    {
      path: '/templates',
      name: 'templates',
      component: () => import('../views/TemplatesView.vue'),
      meta: { keepAlive: true }
    },
    { path: '/accounts', name: 'accounts', component: () => import('../views/AccountsView.vue') },
    { path: '/records', name: 'records', component: () => import('../views/RecordsView.vue') },
    {
      path: '/bt-manage/:animeId?',
      name: 'bt-manage',
      component: () => import('../views/BtManageView.vue'),
      meta: { keepAlive: true }
    },
    { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue') }
  ]
})
