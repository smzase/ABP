import { createApp } from 'vue'
import DashboardMenu from './DashboardMenu.vue'
import { i18n } from './i18n/index.ts'
import './styles/main.css'
import { Desktop, events } from './mygo.ts'
import type { DashboardMenuAction, DashboardMenuRequest } from '@shared/dashboard-menu.ts'

type Phase = { id: string; phase: 'open' | 'closed' }
let current = ''
const menu = Object.freeze({
  onState: (callback: (request: DashboardMenuRequest) => void) => events.menuState.on(data => {
    const request = data as unknown as DashboardMenuRequest
    current = request.id
    callback(request)
  }),
  onPresentation: (callback: (value: Phase) => void) => events.menuPhase.on(value => callback(value as Phase)),
  hidden: (id: string) => Desktop.menuReply({ type: 'hidden', id }),
  painted: (id: string, size: { width: number; height: number }) => Desktop.menuReply({ type: 'painted', id, ...size }),
  action: (id: string, action: DashboardMenuAction) => Desktop.menuReply({ type: 'action', id, action })
})
declare global {
  interface Window { dashboardMenu: typeof menu }
}
window.dashboardMenu = menu
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') void Desktop.menuReply({ type: 'dismiss', id: current })
})

createApp(DashboardMenu).use(i18n).mount('#app')
void Desktop.menuReply({ type: 'ready' })
