import { Desktop, Network, events, type Bounds, type PageState } from '../mygo.ts'
import { ANIBT_WEB_ORIGIN, anibtChallengeScript, anibtLoginScript, anibtPathname, anibtSignInUrl, anibtThemeScript, hasAnibtWebSession, isAnibtWebUrl, localizedAnibtUrl } from '@shared/anibt-web.ts'
import { dashboardDestinationUrl, dashboardLocation, type DashboardNavigationAction, type DashboardNavigationState } from '@shared/dashboard-navigation.ts'
import type { AnibtWebAccount, AppData, Locale, SiteLoginResult, ThemeMode } from '@shared/types.ts'
import type { DashboardMenuAction, DashboardMenuEvent, DashboardMenuRequest, DashboardMenuSettings } from '@shared/dashboard-menu.ts'
import { cookies, delay, emptyAccount, ok } from './services.ts'

const empty = { x: 0, y: 0, width: 0, height: 0 }
let dashboardBounds = empty, loginBounds = empty
let visible = false, challenge = false
let generation = 0, identity = 0, dashboardGeneration = 0
let theme: ThemeMode = 'light'
let locale: Locale = 'zh-CN'
let agent = ''
let sessionReady = false
let pendingLocale = Promise.resolve()
let navigation: DashboardNavigationState = { loggedIn: false, groupSlug: '', section: null, canGoBack: false, canGoForward: false }
let activeMenu: DashboardMenuRequest | undefined
let menuVisible = false, menuClosing = false
let loginFailure = ''
let dashboardFailure = ''
let dashboardLoaded = false
let lastUrl = ''
let inspecting = false

function signal<Value>() {
  const listeners = new Set<(value: Value) => void>()
  return {
    on(callback: (value: Value) => void) { listeners.add(callback); return () => { listeners.delete(callback) } },
    emit(value: Value) { for (const listener of listeners) listener(value) }
  }
}
const height = signal<number>(), nav = signal<DashboardNavigationState>(), menuEvent = signal<DashboardMenuEvent>()

export async function initWeb(data: AppData) {
  theme = data.settings.appearance.mode
  locale = data.settings.locale
  agent = await Desktop.agent() || data.anibtWebAccount.userAgent
  await Network.seed('', 'anibt', data.anibtWebAccount.cookies)
  await Network.locale(locale)
  sessionReady = true
}

export async function mergeSession(data: AppData) {
  if (!sessionReady) return
  data.anibtWebAccount.cookies = await cookies('', 'anibt')
  data.anibtWebAccount.userAgent = agent
}

function identify(links: string[]) {
  if (!navigation.loggedIn || navigation.groupSlug) return
  const groups = new Set(links.flatMap(link => {
    try { return dashboardLocation(new URL(link, ANIBT_WEB_ORIGIN).href).groupSlug || [] } catch { return [] }
  }))
  if (groups.size === 1) {
    navigation.groupSlug = [...groups][0]
    nav.emit(navigation)
  }
}

async function discover(request: number) {
  const reply = await Network.sessionRequest('', 'anibt', 'groups', { ...emptyAccount, userAgent: agent }, '')
  if (identity !== request || !ok(reply)) return
  identify([reply.url, ...Array.from(reply.text.matchAll(/href=["']([^"']+)["']/g), match => match[1])])
}

async function checkAnibtWeb(): Promise<SiteLoginResult> {
  const request = ++identity
  let valid = false, message = '尚未登录。请点击登录，并在账号页完成“我是人类”验证。'
  try {
    const reply = await Network.sessionRequest('', 'anibt', 'check', { ...emptyAccount, userAgent: agent }, '')
    if (!ok(reply)) throw new Error(`HTTP ${reply.status}`)
    valid = hasAnibtWebSession(JSON.parse(reply.text))
    if (valid) message = 'AniBT 网页已登录'
  } catch (error) { message = `无法确认 AniBT 登录状态，请重试：${error}` }
  if (identity === request) {
    navigation.loggedIn = valid
    if (!valid) navigation.groupSlug = ''
    else if (!navigation.groupSlug) void discover(request).catch(() => undefined)
    nav.emit(navigation)
  }
  return { ok: valid, message, cookies: await cookies('', 'anibt'), userAgent: agent }
}

function locationChanged(state: PageState) {
  lastUrl = state.url
  const current = dashboardLocation(state.url)
  if (isAnibtWebUrl(state.url) && anibtPathname(new URL(state.url).pathname).startsWith('/auth/')) {
    navigation.loggedIn = false
    navigation.groupSlug = ''
  }
  if (navigation.loggedIn && current.groupSlug) navigation.groupSlug = current.groupSlug
  navigation = { ...navigation, section: current.section, canGoBack: state.back, canGoForward: state.forward }
  nav.emit(navigation)
}

const applyTheme = (name: string) => Desktop.inspect(name, anibtThemeScript(theme)).catch(() => undefined)
async function inspectDashboard() {
  if (!visible || !dashboardLoaded || inspecting) return
  inspecting = true
  const request = dashboardGeneration
  try {
    const result = await Desktop.inspect('dashboard', `(() => {
      if (!window.__abpObserve) {
        window.__abpObserve = true
        addEventListener('pointerdown', () => { window.__abpDismiss = true }, true)
        addEventListener('keydown', event => { if (event.key === 'Escape') window.__abpDismiss = true }, true)
      }
      const dismiss = window.__abpDismiss
      window.__abpDismiss = false
      return [location.href, !!dismiss]
    })()`)
    if (request !== dashboardGeneration || !Array.isArray(result)) return
    const [url, dismiss] = result
    if (dismiss && activeMenu) await hideMenu()
    if (url !== lastUrl && isAnibtWebUrl(url)) {
      const state = await Desktop.page('dashboard', 'state')
      if (request === dashboardGeneration) locationChanged({ ...state, url })
    }
  } catch { return } finally { inspecting = false }
}
setInterval(() => { void inspectDashboard() }, 300)
events.pageUpdate.on(state => {
  if (state.name === 'login') {
    if (state.event === 'failed') loginFailure = state.failure
    if (state.event === 'navigate') { challenge = false; void Desktop.place('login', loginBounds, false, false) }
  } else {
    if (state.event === 'failed') dashboardFailure = state.failure
    if (state.event === 'loaded' && isAnibtWebUrl(state.url)) {
      dashboardLoaded = true
      void inspectDashboard()
    }
    locationChanged(state)
    if (state.event === 'loaded' && !navigation.groupSlug) {
      void Desktop.inspect('dashboard', `Array.from(document.links,link=>link.href).slice(0,100)`).then(links => {
        if (Array.isArray(links)) identify(links)
      }).catch(() => undefined)
    }
  }
  if (state.event === 'loaded' || state.event === 'ready') void applyTheme(state.name)
})

async function reloadDashboard() {
  const state = await Desktop.page('dashboard', 'state')
  if (!state.name || !isAnibtWebUrl(state.url)) return
  const auth = anibtPathname(new URL(state.url).pathname).startsWith('/auth/')
  const target = auth ? dashboardDestinationUrl('home', '', locale) : localizedAnibtUrl(state.url, locale)
  await Desktop.page('dashboard', target === state.url ? 'reload' : target)
}

async function switchPageLocale(name: 'dashboard' | 'login', next: Locale) {
  const revision = name === 'dashboard' ? dashboardGeneration : generation
  const state = await Desktop.page(name, 'state')
  if (!state.name) return
  const current = await Desktop.inspect(name, 'location.href').catch(() => state.url)
  if (next !== locale || revision !== (name === 'dashboard' ? dashboardGeneration : generation)) return
  if (typeof current !== 'string' || !isAnibtWebUrl(current)) return
  const target = localizedAnibtUrl(current, next)
  if (target !== current) await Desktop.page(name, target)
}

async function cancelAnibtWebLogin() {
  generation++
  challenge = false
  await Desktop.page('login', 'destroy')
}

async function loginAnibtWeb(account: AnibtWebAccount, mode: ThemeMode, bounds: Bounds): Promise<SiteLoginResult> {
  const request = ++generation
  theme = mode
  loginBounds = bounds
  loginFailure = ''
  const previous = await checkAnibtWeb()
  if (previous.ok) { await reloadDashboard(); return previous }
  const cancelled = { ...previous, ok: false, message: '已取消登录，尚未完成登录验证' }
  if (request !== generation) return cancelled
  if (!account.username.trim() || !account.password) return { ...previous, message: '请先填写邮箱和密码' }
  const script = anibtLoginScript(account.username.trim(), account.password)
  const started = Date.now()
  let ready = false, lastHeight = 0
  try {
    await Desktop.page('login', anibtSignInUrl(locale))
    while (request === generation) {
      await delay(200)
      if (request !== generation) break
      const state = await Desktop.page('login', 'state')
      if (loginFailure || (!ready && Date.now() - started > 30000)) {
        const result = await checkAnibtWeb()
        return result.ok ? result : { ...result, message: loginFailure || '无法加载 AniBT 人机验证，请检查网络后重试' }
      }
      if (!isAnibtWebUrl(state.url)) continue
      const current = await Desktop.inspect('login', 'location.href').catch(() => state.url)
      if (typeof current === 'string' && isAnibtWebUrl(current) && anibtPathname(new URL(current).pathname) !== '/auth/sign-in') {
        const result = await checkAnibtWeb()
        if (result.ok) { await reloadDashboard(); return result }
        await delay(800)
        continue
      }
      try {
        if (!challenge) await Desktop.inspect('login', script)
        const measured = await Desktop.inspect('login', anibtChallengeScript())
        if (typeof measured !== 'number' || measured <= 0 || request !== generation) continue
        const next = Math.max(88, Math.min(320, measured))
        if (next !== lastHeight) { lastHeight = next; height.emit(next) }
        if (!challenge) {
          challenge = ready = true
          await Desktop.place('login', loginBounds, true, false)
        }
      } catch { continue }
    }
    return cancelled
  } finally { if (generation === request) await cancelAnibtWebLogin() }
}

async function openDashboard(bounds: Bounds, mode: ThemeMode) {
  const request = ++dashboardGeneration
  dashboardBounds = bounds
  theme = mode
  visible = true
  dashboardFailure = ''
  const state = await Desktop.page('dashboard', 'state')
  if (!state.name || !isAnibtWebUrl(state.url) || !dashboardLoaded) {
    dashboardLoaded = false
    await Desktop.page('dashboard', dashboardDestinationUrl('home', '', locale))
    const start = Date.now()
    while (!dashboardLoaded && request === dashboardGeneration) {
      if (dashboardFailure || Date.now() - start > 30000) {
        await Desktop.page('dashboard', 'destroy')
        throw new Error(dashboardFailure || 'AniBT 加载超时')
      }
      await delay(50)
    }
  }
  if (request !== dashboardGeneration) return
  locationChanged(await Desktop.page('dashboard', 'state'))
  await applyTheme('dashboard')
  if (visible && request === dashboardGeneration) await Desktop.place('dashboard', dashboardBounds, true, false)
}

async function closeDashboard() {
  dashboardGeneration++
  visible = dashboardLoaded = false
  resetMenu()
  await Desktop.page('dashboard', 'destroy')
  locationChanged({ name: '', url: '', event: '', back: false, forward: false, failure: '' })
}

function resetMenu() {
  const id = activeMenu?.id
  activeMenu = undefined
  menuClosing = menuVisible = false
  if (id) menuEvent.emit({ type: 'closed', id })
}

async function hidden(id: string) {
  if (activeMenu?.id !== id || !menuClosing) return
  resetMenu()
  await Desktop.place('menu', empty, false, false)
}

async function hideMenu(id = activeMenu?.id) {
  if (!id || activeMenu?.id !== id || menuClosing) return
  menuClosing = true
  if (!menuVisible) return hidden(id)
  setTimeout(() => { void hidden(id) }, 500)
  await Desktop.menu({ id, phase: 'closed' }).catch(() => hidden(id))
}

async function painted(request: DashboardMenuRequest, width: number, height: number) {
  const { id, anchor, side, kind } = request
  if (menuClosing || !Number.isFinite(width) || !Number.isFinite(height)) return
  let x = anchor.x, y = anchor.y - height - 6
  if (side === 'bottom') y = anchor.y + anchor.height + 6
  if (side === 'left' || side === 'right') {
    x = side === 'right' ? anchor.x + anchor.width + 6 : anchor.x - width - 6
    y = anchor.y + (anchor.height - height) / 2
  }
  const first = !menuVisible
  menuVisible = true
  await Desktop.place('menu', { x: Math.min(x, innerWidth - width), y: Math.min(y, innerHeight - height), width, height }, true, first && kind !== 'tooltip')
  if (first && id === activeMenu?.id && !menuClosing) await Desktop.menu({ id, phase: 'open' })
}

events.menuMessage.on(message => {
  const request = activeMenu
  if (!request || message.id !== request.id) return
  if (message.type === 'hidden') void hidden(request.id)
  if (message.type === 'dismiss') void hideMenu(request.id)
  if (message.type === 'painted') void painted(request, Number(message.width), Number(message.height))
  if (message.type !== 'action' || request.kind === 'tooltip' || menuClosing) return
  const action = message.action as DashboardMenuAction
  if ((action?.type === 'accent' && /^#[\da-f]{6}$/i.test(action.value)) || (action?.type === 'theme' && ['light','dark'].includes(action.value)) ||
    (action?.type === 'locale' && ['en','zh-CN','zh-TW'].includes(action.value))) menuEvent.emit({ type: 'action', action })
})
window.addEventListener('resize', () => void hideMenu())

export const web = {
  checkAnibtWeb, loginAnibtWeb, cancelAnibtWebLogin, onAnibtWebLoginHeight: height.on,
  setAnibtWebLoginBounds(bounds: Bounds) { loginBounds = bounds; return Desktop.place('login', bounds, challenge, false) },
  async logoutAnibtWeb(clear: boolean) {
    identity++
    await closeDashboard()
    await Network.logout(clear)
    await Network.locale(locale)
    navigation.loggedIn = false
    navigation.groupSlug = ''
    nav.emit(navigation)
  },
  openAnibtDashboard: openDashboard, closeAnibtDashboard: closeDashboard,
  reloadAnibtDashboard: reloadDashboard,
  setAnibtDashboardBounds(bounds: Bounds) { dashboardBounds = bounds; return Desktop.place('dashboard', bounds, visible && dashboardLoaded, false) },
  setAnibtDashboardVisible(show: boolean) {
    visible = show
    if (!show) { dashboardGeneration++; resetMenu() }
    return Desktop.place('dashboard', dashboardBounds, show && dashboardLoaded, false)
  },
  async navigateAnibtDashboard(action: DashboardNavigationAction) {
    if (action !== 'back' && action !== 'forward' && action !== 'home' && !navigation.loggedIn) throw new Error('AniBT web login required')
    const target = action === 'back' || action === 'forward' ? action : dashboardDestinationUrl(action, navigation.groupSlug, locale)
    locationChanged(await Desktop.page('dashboard', target))
  },
  getDashboardNavigationState: async () => navigation, onDashboardNavigationState: nav.on,
  async setAnibtDashboardTheme(mode: ThemeMode) { theme = mode; await Promise.all([applyTheme('dashboard'), applyTheme('login')]) },
  setAnibtWebLocale(next: Locale) {
    if (next === locale) return pendingLocale
    locale = next
    pendingLocale = pendingLocale.catch(() => undefined).then(async () => {
      if (next !== locale) return
      await Network.locale(next)
      if (next === locale) await Promise.all([switchPageLocale('dashboard', next), switchPageLocale('login', next)])
    })
    return pendingLocale
  },
  async showDashboardMenu(request: DashboardMenuRequest) {
    if (!visible || !dashboardLoaded || (request.kind === 'tooltip' && activeMenu && activeMenu.kind !== 'tooltip')) return false
    if (activeMenu) { resetMenu(); await Desktop.place('menu', empty, false, false) }
    activeMenu = request
    await Desktop.menu({ ...request })
    return true
  },
  hideDashboardMenu: hideMenu, onDashboardMenuEvent: menuEvent.on,
  async updateDashboardMenu(settings: DashboardMenuSettings) {
    if (activeMenu && !menuClosing) { activeMenu.settings = settings; await Desktop.menu({ ...activeMenu }) }
  }
}
