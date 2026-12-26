import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { defaultSiteAccount } from '../src/shared/sites.ts'

export async function checkCaptcha() {
  const aliases = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@shared/')) {
        return next(new URL(specifier.replace('@shared/', '../src/shared/'), import.meta.url).href, context)
      }
      return next(specifier, context)
    }
  })
  const services = await import('../src/renderer/src/lib/services.ts').finally(() => aliases.deregister())
  const sessions = new Map()
  const cookie = value => ({ name: 'session', value, domain: 'www.dmhy.org', path: '/', secure: true, httpOnly: true })
  const account = { ...defaultSiteAccount('dmhy'), username: 'demo', password: 'fixture', userAgent: 'fixture', cookies: [cookie('saved')] }
  const login = group => services.loginSite(group, 'dmhy', account, '1234')
  const check = group => services.checkSite('dmhy', account, group)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let rejectPage = false
  let logins = 0
  const calls = {
    'Network.Seed': (group, site, values) => { sessions.set(group, values) },
    'Network.Cookies': group => {
      assert.ok(sessions.has(group), 'read cookies before first seed')
      return sessions.get(group)
    },
    'Network.SessionRequest': (group, site, action, credentials, url) => {
      assert.equal(site, 'dmhy')
      const current = sessions.get(group)[0]?.value
      if (action === 'captcha') {
        sessions.set(group, [cookie(`captcha-${group}`)])
        return { status: 200, text: 'data:image/png;base64,AA==' }
      }
      if (action === 'login') {
        logins++
        assert.equal(current, `captcha-${group}`)
        sessions.set(group, [cookie(`signed-in-${group}`)])
        return { status: 200, text: '登录成功' }
      }
      assert.equal(action, 'page')
      assert.equal(current, 'saved')
      sessions.set(group, [cookie('rotated')])
      if (rejectPage) throw new Error('offline fixture')
      return { status: 200, url, text: '<select name="team_id"><option value="0">个人</option></select>' }
    },
    'Torrents.Add': () => 'fixture',
    'Torrents.Archive': () => {},
    'Torrents.Remove': () => {},
    'Publisher.Publish': async (site, credentials, data) => {
      entered.resolve()
      await release.promise
      assert.equal(sessions.get(data.groupId)[0].value, 'rotated')
      return { status: 200, text: '上傳成功<a href="/topics/view/1_test.html">Test</a>' }
    }
  }
  const original = globalThis.mygo
  globalThis.mygo = { callWith: async (method, args) => calls[method](...args) }
  try {
    assert.equal((await check('first')).ok, true)
    assert.equal((await services.captcha('first', account)).ok, true)
    assert.equal((await check('first')).ok, true)
    assert.equal((await login('first')).ok, true)
    assert.equal((await login('first')).ok, false)

    await services.captcha('first', account)
    rejectPage = true
    assert.equal((await check('first')).ok, false)
    rejectPage = false
    assert.equal((await login('first')).cookies[0].value, 'signed-in-first')

    await services.captcha('first', account)
    const meta = await services.addTorrentBytes('test.torrent', new TextEncoder().encode('d4:infod6:lengthi1e4:name1:xee'))
    const publishing = services.localPublish({ groupId: 'first', sites: ['dmhy'], title: 'Test', descriptionMd: '',
      torrentToken: meta.token, recordId: 'fixture' }, [{ id: 'first', sites: { dmhy: account } }])
    await Promise.race([entered.promise, publishing.then(() => assert.fail('upload never started'))])
    const concurrentCheck = check('first')
    const concurrentLogin = login('first')
    assert.equal((await services.captcha('second', account)).ok, true)
    assert.equal((await login('second')).ok, true)
    release.resolve()
    assert.equal((await publishing).ok, true)
    assert.equal((await concurrentCheck).ok, true)
    assert.equal((await concurrentLogin).ok, true)
    await services.removeTorrent(meta.token)

    await services.captcha('first', account)
    await Promise.all([check('first'), services.clearSiteCookies('first', 'dmhy')])
    assert.deepEqual(sessions.get('first'), [])
    assert.equal((await login('first')).ok, false)
    assert.equal(logins, 4)
  } finally {
    release.resolve()
    if (original === undefined) delete globalThis.mygo
    else globalThis.mygo = original
  }
}
