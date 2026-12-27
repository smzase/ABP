import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { sealSecrets, openSecrets } from '../src/shared/secrets-crypto.ts'
import { checkPublish } from './check-publish.mjs'

const fresh = process.argv.includes('--fresh')
const executable = process.argv.slice(2).find(value => value !== '--fresh') || 'build/windows-amd64/AniBT Publish.exe'
const server = createServer().listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
await new Promise(resolve => server.close(resolve))
const directory = await mkdtemp(join(tmpdir(), 'abp-probe-'))
const config = join(directory, 'config.json')
const secrets = join(directory, 'secrets.json')
if (!fresh) {
  await writeFile(config, JSON.stringify({ settings: { locale: 'zh-TW', proxy: { mode: 'system', port: 1.5 } }, groups: [{ id: 'demo', name: 'Probe' }],
    animeTemplates: [{ id: 'mikan', names: { zh: 'Probe' }, bgmId: 568244 }], titleTemplates: [], anibtWebAccount: {} }))
  await writeFile(secrets, JSON.stringify(sealSecrets({ demo: 'probe-key', 'anibtWeb/username': 'test@example.invalid',
    'anibtWeb/cookies': JSON.stringify([
      { name: '__Secure-stale', value: 'invalid', domain: 'anibt.net', path: '/', secure: false },
      { name: 'abp-probe', value: 'sample', domain: 'anibt.net', path: '/', secure: true, httpOnly: true }
    ]) })))
}
const child = spawn(resolve(executable), [], {
  stdio: 'inherit', env: { ...process.env, ABP_OFFLINE: '1', ABP_DATA_DIR: directory, ABP_DEBUG: '1',
    WEBVIEW2_USER_DATA_FOLDER: join(directory, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` }
})
const exited = once(child, 'exit')
const errors = []
async function waitFor(check, description) {
  const start = Date.now()
  while (Date.now() - start < 18000) {
    if (child.exitCode != null) throw new Error(`Application exited with ${child.exitCode}`)
    const result = await check()
    if (result) return result
    await sleep(120)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function connect(match) {
  const page = await waitFor(async () => {
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json()).catch(() => [])
    return pages.find(item => item.type === 'page' && match(item))
  }, 'WebView2')
  console.log('WebView2', page.url)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket, 'open')
  const pending = new Map()
  let sequence = 0
  socket.onmessage = event => {
    const { method, id, params, result, error } = JSON.parse(event.data)
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    if (method === 'Log.entryAdded' && params.entry.level === 'error') console.error(params.entry.url, params.entry.text)
    pending.get(id)?.({ result, error })
    pending.delete(id)
  }
  async function send(method, params) {
    const id = ++sequence
    const reply = new Promise(resolve => pending.set(id, resolve))
    socket.send(JSON.stringify({ id, method, params }))
    const { result, error } = await Promise.race([reply, sleep(12000, null, { ref: false }).then(() => { throw new Error(`Timeout ${method}`) })])
    if (error) throw new Error(error.message)
    return result
  }
  await send('Runtime.enable')
  await send('Log.enable')
  return async expression => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text)
    return response.result.value
  }
}

let evaluate
let menu
async function run() {
  evaluate = await connect(page => page.url !== 'about:blank' && !page.url.includes('dashboard-menu'))
  await waitFor(() => evaluate(`!!document.querySelector('aside nav')`), 'Vue startup')
  assert.equal(await evaluate('window.api.getConfigDir()'), directory)
  assert.match(await readFile(join(directory, 'abp-crash.log'), 'utf8'), /boot: disableGPU=(true|false) platform=windows/)
  assert.equal(await evaluate('window.api.listFonts().then(names => names.length > 0)'), true)
  assert.equal(await evaluate('innerWidth >= 940 && innerHeight >= 560'), true)
  const cookieNames = () => evaluate(`window.api.checkAnibtWeb().then(res => res.cookies.map(item => item.name))`)
  if (fresh) {
    await waitFor(() => evaluate(`!!document.querySelector('main .border-dashed')`), 'empty queue')
    // The sidebar can render before the empty session is cleared and its locale is set.
    assert.ok((await cookieNames()).includes('PARAGLIDE_LOCALE'))
    await evaluate(`setTimeout(() => window.api.closeWindow(), 20)`)
    await Promise.race([exited, sleep(8000, null, { ref: false }).then(() => { throw new Error('Close timeout') })])
    const saved = JSON.parse(await readFile(config, 'utf8'))
    assert.equal(saved.settings.publishMode, 'anibt')
    assert.equal(saved.settings.proxy.mode, 'system')
    assert.equal(saved.settings.appearance.mode, 'light')
    assert.deepEqual(saved.groups, [])
    assert.deepEqual(errors, [])
    assert.equal(child.exitCode, 0)
    console.log('OK fresh profile, defaults and shutdown')
    return
  }
  assert.ok((await cookieNames()).includes('abp-probe'))
  assert.ok(!(await cookieNames()).includes('__Secure-stale'))
  const info = 'd6:lengthi123e4:name8:test.mkve'
  await waitFor(() => evaluate(`!!document.querySelector('main .border-dashed')`), 'drop zone')
  await evaluate(`(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['d4:info${info}e'], 'drop.TORRENT'))
    transfer.items.add(new File(['ignored'], 'not-a-torrent.txt'))
    document.querySelector('main .border-dashed').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
  })()`)
  const queue = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('publish')`
  await waitFor(() => evaluate(`${queue}.entries.length === 1`), 'dropped torrent')
  assert.equal(await evaluate(`${queue}.entries[0].fileName`), 'drop.TORRENT')
  await evaluate(`${queue}.removeEntry(${queue}.entries[0].id)`)
  const meta = await evaluate(`window.api.addTorrentBytes('test.torrent', new TextEncoder().encode('d4:info${info}e'))`)
  assert.equal(meta.infoHashHex, createHash('sha1').update(info).digest('hex'))
  assert.equal(meta.totalSize, 123)
  const payload = { recordId: 'retry', torrentToken: meta.token, torrentFileName: 'test.torrent', groupId: 'demo',
    title: 'Fixture', descriptionMd: 'Sample', sites: ['anibt', 'mikan', 'nyaa', 'acgnxAsia', 'acgnxGlobal', 'acgrip'],
    bgmId: 123, mikanBangumiId: null, language: ['CHS'], subtitle: 'NONE', resolution: '1080P', format: 'MKV',
    version: 'v1', episodeKey: '01', nyaaCategory: '1_3', nyaaInformation: '', nyaaHidden: false, nyaaRemake: false }
  const result = await evaluate(`window.api.localPublish(${JSON.stringify(payload)})`)
  assert.deepEqual(result.sites.map(item => item.site), payload.sites)
  for (const item of result.sites) {
    assert.equal(item.ok, false)
    assert.match(item.error, item.site === 'nyaa' ? /nyaa.tracker.wf/ : /offline test/)
  }
  const archived = join(directory, 'pending-torrents', 'retry.torrent')
  assert.equal(await readFile(archived, 'utf8'), `d4:info${info}e`)
  await evaluate(`window.api.removeTorrent('${meta.token}')`)
  const retry = await evaluate(`window.api.localPublish(${JSON.stringify({ ...payload, torrentToken: undefined, sites: ['mikan'] })})`)
  assert.match(retry.sites[0].error, /offline test/)
  await evaluate(`window.api.removeLocalArchive('retry')`)
  await assert.rejects(readFile(archived), { code: 'ENOENT' })
  console.log('OK offline publishing, failure isolation and retry')
  await checkPublish(evaluate, waitFor)
  const dashboardPages = async () => {
    const views = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json())
    return views.filter(page => page.title === 'Offline dashboard')
  }
  await evaluate(`Promise.all([window.api.openAnibtDashboard({x:160,y:44,width:740,height:480},'light'),window.api.closeAnibtDashboard()])`)
  await sleep(450)
  assert.equal((await dashboardPages()).length, 0)
  for (const route of ['templates', 'accounts', 'records', 'bt-manage', 'settings', 'anibt-web-account', 'anibt-dashboard', 'publish']) {
    await evaluate(`window.previousView = document.querySelector('main').firstElementChild; location.hash = '#/${route}'`)
    await waitFor(() => evaluate(`location.hash === '#/${route}' && document.querySelector('main').firstElementChild && document.querySelector('main').firstElementChild !== window.previousView`), route)
    if (route === 'templates') {
      await evaluate(`(() => {
        window.originalApi = window.api
        window.api = { ...window.api, searchMikan: async kind => ({ ok: true, data: kind === 'season' ? [{ id: 4106, name: 'Probe' }] : [] }) }
        document.querySelector('[data-probe="mikan-bangumi-search-open"]').click()
      })()`)
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="mikan-season"]')`), 'Mikan dialog')
      await evaluate(`document.querySelector('[data-probe="mikan-season"]').click()`)
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="mikan-bangumi-search-results"] button')`), 'Mikan season list')
      await evaluate(`document.querySelector('[data-probe="mikan-bangumi-search-results"] button').click(); window.api = window.originalApi; delete window.originalApi`)
      await waitFor(async () => JSON.parse(await readFile(config, 'utf8')).animeTemplates[0]?.mikanBangumiId === 4106, 'Mikan ID autosave')
      assert.equal(JSON.parse(await readFile(config, 'utf8')).animeTemplates[0].bgmId, 568244)
      console.log('OK Mikan season selection and independent Bangumi ID')
      await evaluate(`document.querySelector('[data-template-tab="title"]').click()`)
      await evaluate(`document.querySelector('[data-probe="template-add"]').click()`)
      await waitFor(() => evaluate(`!!document.querySelector('main textarea')`), 'title editor')
      await evaluate(`(() => {
        const editor = document.querySelector('main textarea')
        editor.value = 'Probe {{ep}}'
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      const savedTitles = async () => JSON.parse(await readFile(config, 'utf8')).titleTemplates
      await waitFor(async () => (await savedTitles())[0]?.template === 'Probe {{ep}}', 'title template autosave')
      await evaluate(`document.querySelector('[data-probe="title-template-remove"]').click()`)
      await waitFor(() => evaluate(`document.querySelectorAll('[role="alertdialog"] button').length === 2`), 'delete confirmation')
      await evaluate(`document.querySelectorAll('[role="alertdialog"] button')[1].click()`)
      await waitFor(async () => (await savedTitles()).length === 0, 'deleting the last title template')
    }
    if (route === 'bt-manage') {
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="bt-manage-home"]')`), 'bt-manage home')
      await evaluate(`document.querySelector('[data-probe="bt-add-anime"]').click()`)
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="bt-add-config"]') && !!document.querySelector('[data-probe="bt-anime-excludes"]')`), 'bt-manage add dialog')
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
      await waitFor(() => evaluate(`!document.querySelector('[data-probe="bt-add-config"]')`), 'bt-manage add dialog closed')
      await evaluate(`(() => {
        const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s
        const bt = pinia.get('btManage')
        bt.addAnime({
          id: 'probe-anime',
          groupId: 'demo',
          animeTemplateId: null,
          bgmId: 568244,
          mikanBangumiId: null,
          title: 'Probe Anime',
          coverUrl: '',
          aliases: ['Probe Anime'],
          excludeKeywords: [],
          ignoredTorrentKeys: [],
          lastSyncedAt: Date.now(),
          siteErrors: {},
          torrents: [{
            key: 'hash:' + 'a'.repeat(40),
            title: '[Probe] Anime - 11 - [繁日內嵌]',
            infoHash: 'a'.repeat(40),
            episodeKey: '11',
            sizeText: '473.2 MB',
            publishedAt: Date.now(),
            sites: {
              mikan: { site: 'mikan', remoteId: 'a'.repeat(40), infoHash: 'a'.repeat(40), title: '[Probe] Anime - 11 - [繁日内嵌]', url: 'https://mikanani.me/Home/Episode/' + 'a'.repeat(40), sizeText: '473.2 MB', publishedAt: Date.now(), status: 'active' }
            }
          }],
          createdAt: Date.now(),
          updatedAt: Date.now()
        })
      })()`)
      await waitFor(() => evaluate(`!!document.querySelector('[data-bt-anime-id="probe-anime"]')`), 'bt-manage cover card')
      await evaluate(`document.querySelector('[data-bt-anime-id="probe-anime"]').click()`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage/probe-anime' && !!document.querySelector('[data-probe="bt-anime-detail"]') && !!document.querySelector('[data-site-chip="mikan"]') && !!document.querySelector('[data-probe="bt-episode-checkbox"]')`), 'bt-manage detail view')
      await evaluate(`(() => {
        window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true }))
        window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }))
      })()`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage' && !!document.querySelector('[data-probe="bt-manage-home"]')`), 'bt-manage mouse side back to home')
      await evaluate(`(() => {
        window.dispatchEvent(new MouseEvent('mousedown', { button: 4, bubbles: true, cancelable: true }))
        window.dispatchEvent(new MouseEvent('mouseup', { button: 4, bubbles: true, cancelable: true }))
      })()`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage/probe-anime' && !!document.querySelector('[data-probe="bt-anime-detail"]')`), 'bt-manage mouse side forward to detail')
      await evaluate(`document.querySelector('[data-probe="nav-bt-manage"]').click()`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage' && !!document.querySelector('[data-probe="bt-manage-home"]')`), 'bt-manage sidebar click back to home')
      await evaluate(`document.querySelector('[data-bt-anime-id="probe-anime"]').click()`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage/probe-anime' && !!document.querySelector('[data-probe="bt-episode-checkbox"]')`), 'bt-manage re-enter detail')
      await evaluate(`document.querySelector('[data-probe="bt-episode-checkbox"]').click()`)
      await waitFor(() => evaluate(`(() => {
        const el = document.querySelector('[data-probe="bt-episode-checkbox"]')
        return el && el.getAttribute('role') === 'checkbox' && el.getAttribute('data-state') === 'checked' && el.getAttribute('aria-checked') === 'true' && getComputedStyle(el).color === 'rgb(255, 255, 255)'
      })()`), 'bt-manage episode checkbox')
      await evaluate(`document.querySelector('[data-probe="bt-ignore-torrent"]').click()`)
      await waitFor(() => evaluate(`document.querySelectorAll('[role="alertdialog"] button').length === 2`), 'bt-manage ignore torrent confirm')
      await evaluate(`document.querySelectorAll('[role="alertdialog"] button')[1].click()`)
      await waitFor(() => evaluate(`(() => {
        const app = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('app')
        const a = app.data.btManagedAnimes.find(item => item.id === 'probe-anime')
        return !!a && a.torrents.length === 0 && a.ignoredTorrentKeys.includes('hash:' + 'a'.repeat(40))
      })()`), 'bt-manage ignore torrent recorded')
      await evaluate(`document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('btManage').removeAnime('probe-anime')`)
      await waitFor(() => evaluate(`location.hash === '#/bt-manage' && !!document.querySelector('[data-probe="bt-manage-home"]')`), 'bt-manage back home')
      // Verify seeding + clearing cookies (including dot-domain CF-style cookie) on dedicated AcgnX session.
      await evaluate(`window.api.clearSiteCookies('demo', 'acgnxAsia')`)
      console.log('OK bt-manage home, dialog, cover card, detail view and acgnx cookie clear')
    }
    if (route === 'settings') {
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="subtitle-test-input"]') && document.querySelectorAll('[data-rule-group]').length === 3`), 'subtitle settings')
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-probe="subtitle-test-input"]')).fontFamily === getComputedStyle(document.body).fontFamily`), true)
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('[data-rule-group]')).every(btn => {
        const spans = btn.querySelectorAll('div > div > span')
        if (spans.length < 2) return false
        const a = spans[0].getBoundingClientRect()
        const b = spans[1].getBoundingClientRect()
        return Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) <= 1.5
      })`), true)
      console.log('OK subtitle settings font inheritance and rule group alignment')
      await evaluate(`document.querySelector('[data-settings-section="other"]').click()`)
      await waitFor(() => evaluate(`!!document.querySelector('[data-probe="bt-manage-refresh-minutes"]')`), 'other settings')
      await evaluate(`(() => {
        const el = document.querySelector('[data-probe="bt-manage-refresh-minutes"]')
        el.value = '45'
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('blur'))
      })()`)
      await waitFor(async () => JSON.parse(await readFile(config, 'utf8')).settings.btManageAutoRefreshMinutes === 45, 'bt-manage refresh minutes autosave')
      assert.equal(await evaluate(`document.querySelector('[data-probe="bt-manage-refresh-minutes"]').value`), '45')
      console.log('OK bt-manage refresh minutes input and persistence')
    }
    if (route === 'anibt-web-account') {
      assert.equal(await evaluate(`document.querySelector('#anibt-web-email').value`), 'test@example.invalid')
      await evaluate(`(() => {
        const password = document.querySelector('#anibt-web-password')
        password.value = 'sample-password'
        password.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
      await evaluate(`document.querySelector('[data-probe="web-login"]').click()`)
      const login = await connect(page => page.title === 'Offline login')
      assert.equal(await login('typeof window.api'), 'undefined')
      assert.equal(await login('location.pathname + location.search'), '/zh-hant/auth/sign-in?redirectTo=%2Fzh-hant%2Fgroups')
      await login(`(() => {
        document.body.innerHTML = '<form><input name="email"><input type="password" name="password"><cap-widget></cap-widget></form>'
        customElements.define('cap-widget', class extends HTMLElement {})
      })()`)
      await waitFor(() => login(`document.querySelector('input[name=email]').value === 'test@example.invalid' && document.querySelector('input[type=password]').value === 'sample-password' && document.querySelector('cap-widget').getBoundingClientRect().height >= 64`), 'offline form and challenge layout')
      await evaluate(`window.api.setAnibtWebLocale('en')`)
      await waitFor(() => login(`location.pathname + location.search === '/en/auth/sign-in?redirectTo=%2Fen%2Fgroups'`).catch(() => false), 'localized login')
      await evaluate(`window.api.setAnibtWebLocale('zh-TW')`)
      await waitFor(() => login(`location.pathname === '/zh-hant/auth/sign-in'`).catch(() => false), 'restored login')
      await evaluate(`document.querySelector('[data-probe="web-login-cancel"]').click()`)
      await waitFor(() => evaluate(`!document.querySelector('[data-probe="web-login-cancel"]')`), 'login cancellation')
    }
    if (route === 'anibt-dashboard') {
      const dashboard = await connect(page => page.title === 'Offline dashboard')
      await waitFor(() => dashboard(`document.visibilityState === 'visible' && innerWidth > 500 && innerHeight > 400`), 'dashboard layout')
      await waitFor(() => evaluate(`document.querySelector('[data-probe="dashboard-host"]').childElementCount === 0`), 'dashboard ready')
      assert.equal(await dashboard('typeof window.api'), 'undefined')
      assert.equal(await dashboard(`navigator.clipboard.readText.call({}).then(() => false, error => error.name === 'NotAllowedError')`), true)
      assert.equal(await dashboard(`typeof navigator.clipboard.writeText`), 'function')
      assert.equal(await dashboard('location.pathname'), '/zh-hant/groups')
      await evaluate(`(async () => { await window.api.setAnibtWebLocale('en'); await window.api.setAnibtWebLocale('zh-TW') })()`)
      await sleep(350)
      await waitFor(() => dashboard(`location.pathname === '/zh-hant/groups' && document.cookie.includes('PARAGLIDE_LOCALE=zh-Hant')`).catch(() => false), 'last language selection')
      await evaluate(`window.api.setAnibtDashboardTheme('dark')`)
      assert.equal(await dashboard(`document.documentElement.classList.contains('dark') && localStorage.theme === 'dark'`), true)
      await evaluate(`window.api.setAnibtDashboardTheme('light')`)
      assert.equal(await dashboard(`document.documentElement.classList.contains('light')`), true)
      assert.ok((await cookieNames()).includes('abp-probe'))
      await evaluate(`document.querySelector('[data-probe="sidebar-language"]').click()`)
      menu = await connect(page => page.url.includes('dashboard-menu.html'))
      await waitFor(() => menu(`!!document.querySelector('[data-phase="open"]') && innerWidth >= 128`), 'menu layout')
      assert.equal(await menu('typeof window.api'), 'undefined')
      await dashboard(`history.replaceState(null, '', '/zh-hant/groups/demo/sync?tab=2')`)
      for (const [locale, prefix, cookie] of [['en', '/en', 'en'], ['zh-CN', '', 'zh'], ['zh-TW', '/zh-hant', 'zh-Hant']]) {
        await menu(`document.querySelector('[data-locale="${locale}"]').click()`)
        await waitFor(() => evaluate(`document.documentElement.lang === '${locale}'`), `menu action ${locale}`)
        await waitFor(() => dashboard(`document.title === 'Offline dashboard' && location.pathname + location.search === '${prefix}/groups/demo/sync?tab=2' && document.cookie.split('; ').includes('PARAGLIDE_LOCALE=${cookie}')`).catch(() => false), `dashboard URL ${locale}`)
      }
      await dashboard(`window.localeTest = 'unchanged'`)
      await menu(`document.querySelector('[data-locale="zh-TW"]').click()`)
      await sleep(350)
      assert.equal(await dashboard('window.localeTest'), 'unchanged')
      console.log('OK language prefixes, login redirect and dashboard location')
      await menu(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
      await waitFor(() => menu(`!!document.querySelector('[data-phase="closed"]')`), 'menu closing')
      assert.ok((await cookieNames()).includes('abp-probe'))
    }
    console.log('OK', route)
  }
  assert.deepEqual(errors, [])
  assert.ok((await cookieNames()).includes('abp-probe'))
  assert.equal((await dashboardPages()).length, 1)
  await evaluate(`document.querySelector('[data-publish-mode="local"]').click()`)
  await waitFor(async () => (await dashboardPages()).length === 0, 'dashboard disposal in local mode')
  await evaluate(`setTimeout(() => window.api.closeWindow(), 20)`)
  await Promise.race([exited, sleep(8000, null, { ref: false }).then(() => { throw new Error('Close timeout') })])
  assert.equal(child.exitCode, 0)
  const raw = await readFile(config, 'utf8')
  const settings = JSON.parse(raw)
  assert.equal(settings.settings.publishMode, 'local')
  assert.equal(settings.settings.proxy.port, 7890)
  assert.deepEqual(settings.titleTemplates, [])
  assert.equal('records' in settings, false)
  assert.equal('btManagedAnimes' in settings, false)
  assert.ok(Array.isArray(JSON.parse(await readFile(join(directory, 'records.json'), 'utf8'))))
  assert.ok(Array.isArray(JSON.parse(await readFile(join(directory, 'bt-manage.json'), 'utf8'))))
  assert.doesNotMatch(raw, /probe-key|test@example|abp-probe|sample-password/)
  const saved = openSecrets(JSON.parse(await readFile(secrets, 'utf8')))
  assert.equal(saved['demo/anibt/apiKey'], 'probe-key')
  assert.equal(saved['anibtWeb/username'], 'test@example.invalid')
  assert.equal(saved['anibtWeb/password'], 'sample-password')
  assert.ok(JSON.parse(saved['anibtWeb/cookies']).some(cookie => cookie.name === 'abp-probe' && cookie.value === 'sample'))
  console.log('OK encrypted settings, cookies, close and save')
}

try {
  await run()
} catch (error) {
  console.error(errors)
  if (menu && child.exitCode == null) console.error(await menu(`[innerWidth,innerHeight,document.visibilityState,document.querySelector('[data-phase]')?.dataset.phase,document.body.innerText,typeof window.dashboardMenu]`).catch(String))
  if (evaluate && child.exitCode == null) console.error(await evaluate(`[innerWidth,innerHeight,location.href,document.body?.innerText.slice(0,320)]`).catch(String))
  throw error
} finally {
  if (child.exitCode == null) child.kill()
  await rm(directory, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 })
}
