import { Desktop, Network, events, type Bounds, type PageState } from '../mygo.ts'
import { ANIBT_WEB_ORIGIN, anibtChallengeScript, anibtLoginScript, anibtPathname, anibtSignInUrl, anibtThemeScript, hasAnibtWebSession, isAnibtWebUrl, localizedAnibtUrl } from '@shared/anibt-web.ts'
import { dashboardDestinationUrl, dashboardLocation, type DashboardNavigationAction, type DashboardNavigationState } from '@shared/dashboard-navigation.ts'
import type { AnibtWebAccount, AppData, Locale, SiteLoginResult, ThemeMode } from '@shared/types.ts'
import type { DashboardMenuAction, DashboardMenuEvent, DashboardMenuRequest, DashboardMenuSettings } from '@shared/dashboard-menu.ts'
import { cookies, delay, emptyAccount, ok } from './services.ts'

const empty = { x: 0, y: 0, width: 0, height: 0 }
let dashboardBounds = empty, loginBounds = empty
let visible = false, challenge = false
let identity = 0, dashboardGeneration = 0
let login: { controller: AbortController; done: Promise<SiteLoginResult> } | undefined
type PageName = 'dashboard' | 'login'
type WebPage = { loading?: { locale: Locale } }
const pages: Partial<Record<PageName, WebPage>> = {}
let theme: ThemeMode = 'light'
let locale: Locale = 'zh-CN'
let agent = ''
let savedCookies: AnibtWebAccount['cookies'] = []
let sessionInit: Promise<void> | undefined
let sessionReady = false
let sessionVersion = 0
let appliedLocale: Locale | undefined
let pendingLocale = Promise.resolve()
let navigation: DashboardNavigationState = { loggedIn: false, groupSlug: '', section: null, canGoBack: false, canGoForward: false }
let activeMenu: DashboardMenuRequest | undefined
let menuVisible = false, menuClosing = false
let loginFailure = '', loginDocument = 0, loginStarted = 0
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

export function initWeb(data: AppData) {
  theme = data.settings.appearance.mode
  locale = data.settings.locale
  agent = data.anibtWebAccount.userAgent
  savedCookies = data.anibtWebAccount.cookies
}

async function ensureSession() {
  if (sessionReady) return
  sessionInit ??= (async () => {
    const currentAgent = await Desktop.agent()
    await Network.seed('', 'anibt', savedCookies)
    do {
      const next = locale
      await Network.locale(next)
      appliedLocale = next
    } while (locale !== appliedLocale)
    agent = currentAgent || agent
    sessionReady = true
  })().finally(() => { sessionInit = undefined })
  await sessionInit
}

export async function readSessionCookies() {
  if (!sessionReady) return
  const version = sessionVersion
  const current = await cookies('', 'anibt')
  if (sessionVersion !== version || !current.length) return
  savedCookies = current
  return current
}

export async function mergeSession(data: AppData) {
  await readSessionCookies().catch(() => undefined)
  data.anibtWebAccount.cookies = savedCookies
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
  await ensureSession()
  if (request !== identity) return { ok: false, cookies: savedCookies, userAgent: agent }
  let valid = false, message = '尚未登录。请点击登录，并在账号页完成“我是人类”验证。'
  try {
    const reply = await Network.sessionRequest('', 'anibt', 'check', { ...emptyAccount, userAgent: agent }, '')
    if (!ok(reply)) throw new Error(`HTTP ${reply.status}`)
    valid = hasAnibtWebSession(JSON.parse(reply.text))
    if (valid) message = 'AniBT 网页已登录'
  } catch (error) { message = `无法确认 AniBT 登录状态，请重试：${error}` }
  if (identity === request) await readSessionCookies()
  if (identity === request) {
    navigation.loggedIn = valid
    if (!valid) navigation.groupSlug = ''
    else if (!navigation.groupSlug) void discover(request).catch(() => undefined)
    nav.emit(navigation)
  }
  return { ok: valid && identity === request, message, cookies: savedCookies, userAgent: agent }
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

function finishLoading(name: PageName, page: WebPage) {
  const requested = page.loading?.locale
  page.loading = undefined
  if (requested && requested !== locale) {
    void pendingLocale.then(() => switchPageLocale(name, page, locale)).catch(() => undefined)
  }
}

events.pageUpdate.on(state => {
  const name = state.name
  if (name !== 'login' && name !== 'dashboard') return
  const page = pages[name]
  if (!page) return
  if (state.event === 'loaded') finishLoading(name, page)
  if (state.event === 'failed') page.loading = undefined
  if (name === 'login') {
    if (state.event === 'failed') loginFailure = state.failure
    if (state.event === 'navigate') {
      identity++
      loginDocument++
      loginStarted = Date.now()
      loginFailure = ''
      challenge = false
      void Desktop.place('login', loginBounds, false, false)
    }
  } else {
    if (state.event === 'failed') dashboardFailure = state.failure
    if (state.event === 'loaded' && isAnibtWebUrl(state.url)) {
      dashboardLoaded = true
      void inspectDashboard()
    }
    locationChanged(state)
    if (state.event === 'loaded' && !navigation.groupSlug) {
      const request = identity
      void Desktop.inspect('dashboard', `Array.from(document.links,link=>link.href).slice(0,100)`).then(links => {
        if (page === pages.dashboard && request === identity && Array.isArray(links)) identify(links)
      }).catch(() => undefined)
    }
  }
  if (state.event === 'loaded' || state.event === 'ready') void applyTheme(state.name)
})

async function loadPage(name: PageName, url: string) {
  const page: WebPage = pages[name] ??= {}
  const previous = page.loading
  const request = page.loading = { locale }
  try {
    const state = await Desktop.page(name, url)
    if (page.loading === request && state.event === 'unchanged') {
      if (previous) page.loading = previous
      else finishLoading(name, page)
    }
    return state
  } catch (error) {
    if (page.loading === request) page.loading = previous
    throw error
  }
}

async function reloadDashboard(authOnly = false, signal?: AbortSignal) {
  const page = pages.dashboard
  if (!page || signal?.aborted) return
  const state = await Desktop.page('dashboard', 'state')
  if (signal?.aborted || page !== pages.dashboard || !state.name || !isAnibtWebUrl(state.url)) return
  const auth = anibtPathname(new URL(state.url).pathname).startsWith('/auth/')
  if (authOnly && !auth) return
  const target = auth ? dashboardDestinationUrl('home', '', locale) : localizedAnibtUrl(state.url, locale)
  await loadPage('dashboard', target === state.url ? 'reload' : target)
}

async function switchPageLocale(name: PageName, page: WebPage | undefined, next: Locale) {
  if (!page || page !== pages[name] || page.loading || next !== locale) return
  const state = await Desktop.page(name, 'state')
  if (!state.name || page !== pages[name]) return
  const current = await Desktop.inspect(name, 'location.href').catch(() => state.url)
  if (next !== locale || page !== pages[name] || page.loading) return
  if (typeof current !== 'string' || !isAnibtWebUrl(current)) return
  const target = localizedAnibtUrl(current, next)
  if (target !== current) await loadPage(name, target)
}

async function cancelAnibtWebLogin() {
  if (!login) return
  identity++
  login.controller.abort()
  await login.done
}

function loginAnibtWeb(account: AnibtWebAccount, mode: ThemeMode, bounds: Bounds): Promise<SiteLoginResult> {
  if (login) return login.done
  const controller = new AbortController()
  const cancelled = new Promise<SiteLoginResult>(resolve => {
    controller.signal.addEventListener('abort', () => {
      resolve({ ok: false, message: '已取消登录，尚未完成登录验证', cookies: savedCookies, userAgent: agent })
    }, { once: true })
  })
  const done = Promise.race([cancelled, runLogin(account, mode, bounds, controller.signal)]).finally(async () => {
    challenge = false
    try {
      if (pages.login) {
        delete pages.login
        await Desktop.page('login', 'destroy')
      }
    } finally { login = undefined }
  })
  login = { controller, done }
  return done
}

async function runLogin(account: AnibtWebAccount, mode: ThemeMode, bounds: Bounds, signal: AbortSignal): Promise<SiteLoginResult> {
  theme = mode
  loginBounds = bounds
  loginFailure = ''
  const previous = await checkAnibtWeb()
  signal.throwIfAborted()
  if (previous.ok) {
    await reloadDashboard(true, signal).catch(() => undefined)
    return previous
  }
  if (!account.username.trim() || !account.password) return { ...previous, message: '请先填写邮箱和密码' }
  const script = anibtLoginScript(account.username.trim(), account.password)
  loginStarted = Date.now()
  let lastHeight = 0
  await loadPage('login', anibtSignInUrl(locale))
  while (true) {
    await delay(200)
    signal.throwIfAborted()
    const revision = loginDocument
    const state = await Desktop.page('login', 'state')
    signal.throwIfAborted()
    if (revision !== loginDocument) continue
    const failure = loginFailure || (!challenge && Date.now() - loginStarted > 30000 ? '无法加载 AniBT 人机验证，请检查网络后重试' : '')
    if (!failure && !isAnibtWebUrl(state.url)) continue
    const current = failure ? '' : await Desktop.inspect('login', 'location.href').catch(() => state.url)
    signal.throwIfAborted()
    if (revision !== loginDocument) continue
    if (failure || (typeof current === 'string' && isAnibtWebUrl(current) && anibtPathname(new URL(current).pathname) !== '/auth/sign-in')) {
      const result = await checkAnibtWeb()
      signal.throwIfAborted()
      if (revision !== loginDocument) continue
      if (result.ok) {
        await reloadDashboard(false, signal).catch(() => undefined)
        return result
      }
      if (failure) return { ...result, message: failure }
      await delay(800)
      continue
    }
    try {
      if (!challenge) await Desktop.inspect('login', script)
      if (signal.aborted || revision !== loginDocument) continue
      const measured = await Desktop.inspect('login', anibtChallengeScript())
      if (typeof measured !== 'number' || measured <= 0 || signal.aborted || revision !== loginDocument) continue
      const next = Math.max(88, Math.min(320, measured))
      if (next !== lastHeight) { lastHeight = next; height.emit(next) }
      if (!challenge) {
        challenge = true
        await Desktop.place('login', loginBounds, true, false)
      }
    } catch { continue }
  }
}

async function openDashboard(bounds: Bounds, mode: ThemeMode) {
  const request = ++dashboardGeneration
  dashboardBounds = bounds
  theme = mode
  visible = true
  dashboardFailure = ''
  await ensureSession()
  if (request !== dashboardGeneration) return
  const state = await Desktop.page('dashboard', 'state')
  if (request !== dashboardGeneration) return
  if (!state.name) delete pages.dashboard
  if (!state.name || !isAnibtWebUrl(state.url) || !dashboardLoaded) {
    dashboardLoaded = false
    if (!pages.dashboard?.loading) await loadPage('dashboard', dashboardDestinationUrl('home', '', locale))
    const start = Date.now()
    while (!dashboardLoaded && request === dashboardGeneration) {
      if (dashboardFailure || Date.now() - start > 30000) {
        await closeDashboard()
        throw new Error(dashboardFailure || 'AniBT 加载超时')
      }
      await delay(50)
    }
  }
  if (request !== dashboardGeneration) return
  const current = await Desktop.page('dashboard', 'state')
  if (request !== dashboardGeneration) return
  locationChanged(current)
  await applyTheme('dashboard')
  if (visible && request === dashboardGeneration) await Desktop.place('dashboard', dashboardBounds, true, false)
}

async function closeDashboard() {
  dashboardGeneration++
  visible = dashboardLoaded = false
  delete pages.dashboard
  resetMenu()
  locationChanged({ name: '', url: '', event: '', back: false, forward: false, failure: '' })
  await Desktop.page('dashboard', 'destroy')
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
    await cancelAnibtWebLogin()
    await closeDashboard()
    await ensureSession()
    await Network.logout(clear)
    sessionVersion++
    savedCookies = []
    navigation.loggedIn = false
    navigation.groupSlug = ''
    nav.emit(navigation)
    appliedLocale = undefined
    await web.setAnibtWebLocale(locale)
  },
  openAnibtDashboard: openDashboard, closeAnibtDashboard: closeDashboard,
  reloadAnibtDashboard: () => reloadDashboard(),
  setAnibtDashboardBounds(bounds: Bounds) { dashboardBounds = bounds; return Desktop.place('dashboard', bounds, visible && dashboardLoaded, false) },
  setAnibtDashboardVisible(show: boolean) {
    visible = show
    if (!show) { dashboardGeneration++; resetMenu() }
    return Desktop.place('dashboard', dashboardBounds, show && dashboardLoaded, false)
  },
  async navigateAnibtDashboard(action: DashboardNavigationAction) {
    const request = dashboardGeneration
    if (!visible || !pages.dashboard) return
    if (action !== 'back' && action !== 'forward' && action !== 'home' && !navigation.loggedIn) throw new Error('AniBT web login required')
    const state = action === 'back' || action === 'forward'
      ? await Desktop.page('dashboard', action)
      : await loadPage('dashboard', dashboardDestinationUrl(action, navigation.groupSlug, locale))
    if (request === dashboardGeneration) locationChanged(state)
  },
  getDashboardNavigationState: async () => navigation, onDashboardNavigationState: nav.on,
  async setAnibtDashboardTheme(mode: ThemeMode) { theme = mode; await Promise.all([applyTheme('dashboard'), applyTheme('login')]) },
  setAnibtWebLocale(next: Locale) {
    if (next === locale && appliedLocale === next) return pendingLocale
    locale = next
    if (!sessionReady) return sessionInit ?? Promise.resolve()
    pendingLocale = pendingLocale.catch(() => undefined).then(async () => {
      if (next !== locale) return
      await Network.locale(next)
      appliedLocale = next
      if (next === locale) await Promise.all([switchPageLocale('dashboard', pages.dashboard, next), switchPageLocale('login', pages.login, next)])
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
