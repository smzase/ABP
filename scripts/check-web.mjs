import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { defaultAppData } from '../src/shared/store-doc.ts'

const origin = 'https://anibt.net'
const sample = { name: 'sample', value: 'fixture', domain: 'anibt.net', path: '/', secure: true, httpOnly: true }
const account = { username: 'test@example.invalid', password: 'fixture', cookies: [sample], userAgent: 'stored' }
const config = { ...defaultAppData(), anibtWebAccount: account }
const anonymous = { status: 200, text: 'null' }
const authenticated = { status: 200, text: JSON.stringify({ user: { id: 'demo' }, session: { id: 'stub' } }) }
const bounds = { x: 160, y: 44, width: 900, height: 650 }
const pages = new Map()
const navigations = []
const callbacks = {}
let saved, seed, sessionReply, currentCookies, nextState, selectedLocale, measurement

const Network = {
  apply: async () => {},
  seed: async (_group, site, values) => {
    assert.equal(site, 'anibt')
    assert.equal(values[0]?.name, sample.name)
    await seed()
  },
  locale: async next => { selectedLocale = next },
  cookies: async () => currentCookies(),
  logout: async () => { currentCookies = () => [] },
  sessionRequest: async (_group, _site, action) => action === 'check' ? sessionReply() : { status: 403 }
}
const Desktop = {
  agent: async () => 'live',
  page: async (name, action) => {
    if (action === pages.get(name)) return { name, url: action, event: 'unchanged', back: false, forward: false }
    if (action === 'state' && nextState) {
      const deferred = nextState
      nextState = undefined
      return deferred.promise
    }
    if (action === 'destroy') pages.delete(name)
    else if (action !== 'state') {
      navigations.push([name, action])
      if (!pages.has(name)) pages.set(name, 'about:blank')
    }
    return { name: pages.has(name) ? name : '', url: pages.get(name) ?? '', back: false, forward: false }
  },
  inspect: async (name, script) => {
    if (script === 'location.href') return pages.get(name)
    if (name === 'login' && script.includes('abp-inline-challenge')) return measurement?.()
  },
  place: async () => {}
}
const Storage = {
  load: async () => structuredClone(config),
  save: async data => { saved = structuredClone(data); return 'mock' }
}
const events = Object.fromEntries(['pageUpdate', 'menuMessage'].map(name => [name, {
  on(callback) { callbacks[name] = callback }
}]))
const bindings = 'export const { Desktop, Network, Storage, events } = globalThis.mockWeb; export const Torrents = {}, Publisher = {}, Covers = {}'
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../mygo.ts') return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(bindings)}` }
    if (specifier.startsWith('@shared/')) return next(new URL(`../src/shared/${specifier.slice(8)}`, import.meta.url).href, context)
    return next(specifier, context)
  }
})
globalThis.window = { addEventListener() {} }
globalThis.mockWeb = { Desktop, Network, Storage, events }
const interval = globalThis.setInterval
globalThis.setInterval = () => {}
try {
  await import('../src/renderer/src/lib/bridge.ts')
} finally {
  hooks.deregister()
  globalThis.setInterval = interval
  delete globalThis.mockWeb
}
const { api } = window

async function until(check, description) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 2000) assert.fail(`Timed out waiting for ${description}`)
    await sleep(5)
  }
}

function finish(name, path) {
  assert.ok(pages.has(name))
  const url = origin + path
  pages.set(name, url)
  callbacks.pageUpdate({ name, url, event: 'navigate', back: false, forward: false })
  callbacks.pageUpdate({ name, url, event: 'loaded', back: false, forward: false })
}

seed = () => { throw new Error('session unavailable') }
currentCookies = () => []
const data = await api.loadStore()
await assert.rejects(api.checkAnibtWeb(), /session unavailable/)
data.anibtWebAccount.cookies = []
await api.saveStore(data)
assert.equal(saved.anibtWebAccount.cookies[0].name, sample.name)
assert.equal(saved.anibtWebAccount.userAgent, 'stored')
const initializing = Promise.withResolvers()
seed = () => initializing.promise
sessionReply = () => anonymous
const retry = api.checkAnibtWeb()
await api.saveStore(data)
assert.equal(saved.anibtWebAccount.cookies[0].name, sample.name)
initializing.resolve()
assert.equal((await retry).ok, false)
await api.saveStore(data)
assert.equal(saved.anibtWebAccount.cookies[0].name, sample.name)
currentCookies = () => [{ ...sample, value: 'updated' }]
await api.saveStore(data)
currentCookies = () => { throw new Error('read failed') }
await api.saveStore(data)
assert.equal(saved.anibtWebAccount.cookies[0].value, 'updated')
assert.equal(saved.anibtWebAccount.userAgent, 'live')
currentCookies = () => [sample]
console.log('✓ 会话故障不阻断启动和本地保存，重试前后保留最近有效的 Cookie')

const opening = api.openAnibtDashboard(bounds, 'light')
await until(() => pages.has('dashboard'), 'initial dashboard navigation')
await api.setAnibtWebLocale('en')
finish('dashboard', '/groups')
await until(() => navigations.at(-1)?.[1] === `${origin}/en/groups`, 'initial dashboard locale')
finish('dashboard', '/en/groups')
await opening
pages.set('dashboard', `${origin}/en/groups/demo/sync?tab=2#draft`)
await api.setAnibtWebLocale('zh-TW')
await api.setAnibtWebLocale('en')
finish('dashboard', '/zh-hant/groups/demo/sync?tab=2#draft')
await until(() => navigations.at(-1)?.[1] === `${origin}/en/groups/demo/sync?tab=2#draft`, 'last locale selection')
finish('dashboard', '/en/groups/demo/sync?tab=2#draft')
assert.equal(selectedLocale, 'en')
navigations.length = 0
await api.setAnibtWebLocale('en')
await api.setAnibtDashboardTheme('dark')
assert.deepEqual(navigations, [])
console.log('✓ 初次加载和快速往返切换均采用最后选择的语言，保留子页、查询与片段')

sessionReply = () => authenticated
assert.equal((await api.loginAnibtWeb(account, 'light', bounds)).ok, true)
assert.deepEqual(navigations, [])
finish('dashboard', '/en/auth/sign-in')
assert.equal((await api.loginAnibtWeb(account, 'light', bounds)).ok, true)
assert.deepEqual(navigations, [['dashboard', `${origin}/en/groups`]])
finish('dashboard', '/en/groups')
console.log('✓ 已登录时不刷新仪表盘草稿，只恢复停留在登录页的仪表盘')

navigations.length = 0
await api.navigateAnibtDashboard('home')
assert.deepEqual(navigations, [])
await api.setAnibtWebLocale('zh-CN')
assert.deepEqual(navigations, [['dashboard', `${origin}/groups`]])
finish('dashboard', '/groups')
finish('dashboard', '/groups/demo')
navigations.length = 0
await api.navigateAnibtDashboard('sync')
await api.setAnibtWebLocale('en')
assert.deepEqual(navigations, [['dashboard', `${origin}/groups/demo/sync`]])
finish('dashboard', '/groups/demo/sync')
await until(() => navigations.at(-1)?.[1] === `${origin}/en/groups/demo/sync`, 'sidebar navigation locale')
finish('dashboard', '/en/groups/demo/sync')
console.log('✓ 重复打开当前页不会阻塞切语言，切换中的侧栏导航保留目标子页')

sessionReply = () => anonymous
await api.checkAnibtWeb()
for (const phase of ['initial', 'verification']) {
  const check = Promise.withResolvers()
  let started = false
  const delayed = () => { started = true; return check.promise }
  sessionReply = phase === 'initial' ? delayed : () => anonymous
  const attempt = api.loginAnibtWeb(account, 'light', bounds)
  if (phase === 'verification') {
    await until(() => pages.has('login'), 'sign-in view')
    await api.setAnibtWebLocale('zh-TW')
    finish('login', '/en/auth/sign-in?redirectTo=%2Fen%2Fgroups')
    await until(() => navigations.some(([name, url]) => name === 'login' && url.endsWith('/zh-hant/auth/sign-in?redirectTo=%2Fzh-hant%2Fgroups')), 'localized login')
    finish('login', '/zh-hant/auth/sign-in?redirectTo=%2Fzh-hant%2Fgroups')
    finish('dashboard', '/zh-hant/groups')
    sessionReply = delayed
    finish('login', '/zh-hant/groups')
  }
  await until(() => started, phase)
  navigations.length = 0
  await api.cancelAnibtWebLogin()
  assert.equal((await attempt).ok, false)
  assert.equal(pages.has('login'), false)
  check.resolve(authenticated)
  await sleep(0)
  assert.equal((await api.getDashboardNavigationState()).loggedIn, false)
  assert.deepEqual(navigations, [])
}
console.log('✓ 取消首次检查或后续验证后，过期响应不再登录、重载或创建视图')

sessionReply = () => anonymous
const heights = []
const unsubscribe = api.onAnibtWebLoginHeight(height => heights.push(height))
const oldMeasurement = Promise.withResolvers()
measurement = () => {
  measurement = undefined
  return oldMeasurement.promise
}
const activeLogin = api.loginAnibtWeb(account, 'light', bounds)
await until(() => pages.has('login'), 'new login')
finish('login', '/zh-hant/auth/sign-in')
await until(() => !measurement, 'old login measurement')
await api.setAnibtWebLocale('en')
finish('login', '/en/auth/sign-in')
finish('dashboard', '/en/groups')
measurement = () => 96
oldMeasurement.resolve(245)
await until(() => heights.length, 'new login measurement')
assert.deepEqual(heights, [96])
await api.cancelAnibtWebLogin()
await activeLogin
unsubscribe()
navigations.length = 0
console.log('✓ 登录页切语言后不会应用旧文档的验证码尺寸')

await api.closeAnibtDashboard()
for (const task of [() => api.openAnibtDashboard(bounds, 'light'), () => api.setAnibtWebLocale('zh-CN')]) {
  const before = await Desktop.page('dashboard', 'state')
  const stale = nextState = Promise.withResolvers()
  const pending = task()
  await until(() => !nextState, 'pending dashboard state')
  await api.closeAnibtDashboard()
  stale.resolve(before)
  await pending
  assert.equal(pages.has('dashboard'), false)
  assert.deepEqual(navigations, [])
  const reopen = api.openAnibtDashboard(bounds, 'light')
  await until(() => pages.has('dashboard'), 'dashboard reopen')
  finish('dashboard', new URL(navigations.at(-1)[1]).pathname)
  await reopen
  navigations.length = 0
}
await api.logoutAnibtWeb(true)
await api.saveStore(data)
assert.deepEqual(saved.anibtWebAccount.cookies, [])
console.log('✓ 关闭后忽略迟到的页面状态和语言导航，主动退出后不恢复旧 Cookie')
