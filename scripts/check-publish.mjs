import assert from 'node:assert/strict'

export async function checkPublish(evaluate, waitFor) {
  const run = callback => evaluate(`(${callback})(window.publishProbe)`)
  await waitFor(() => evaluate(`!!document.querySelector('main .border-dashed')`), 'publish queue')
  try {
    await run(() => {
      const { $pinia, $router } = document.querySelector('#app').__vue_app__.config.globalProperties
      const app = $pinia._s.get('app')
      const store = $pinia._s.get('publish')
      const original = { api: window.api, data: app.data, entries: store.entries, batch: store.batch, stage: store.stage, route: $router.currentRoute.value.fullPath }
      const calls = { preview: [], local: [], retries: [], removed: [] }
      const entries = ['first', 'second'].map(id => ({
        id, torrentToken: id, fileName: `${id}.torrent`, innerName: id, animeTemplateId: 'probe', title: id,
        description: '', episode: '01', subtitleType: 'NONE', languages: [], customTags: [], resolution: '1080p',
        format: 'MKV', version: 'v1', nyaa: false, publishing: false, publishOk: null, expanded: false
      }))
      window.publishProbe = { app, store, original, calls, entries, router: $router }
      window.api = {
        ...original.api,
        saveStore: async () => {},
        closeAnibtDashboard: async () => {},
        removeTorrent: async () => {},
        removeLocalArchive: async id => { calls.removed.push(id) },
        anibtPublish: async payload => {
          calls.preview.push([payload.preview, payload.nyaaCategory])
          return { ok: true, previewUrl: 'https://example.invalid/preview' }
        },
        localPublish: async (payload, group) => {
          if (group?.id !== payload.groupId || group.sites.acgrip.apiToken !== 'mock') throw new Error('missing account snapshot')
          if (payload.torrentToken) {
            calls.local.push(payload.torrentToken)
            return { ok: false, sites: [{ site: 'anibt', ok: true }, { site: 'acgrip', ok: false, error: 'initial failure' }] }
          }
          calls.retries.push(payload.sites)
          return calls.retries.length === 1
            ? { ok: false, sites: [], error: 'mock archive unavailable' }
            : { ok: true, sites: [{ site: 'acgrip', ok: true }] }
        }
      }
      app.data = JSON.parse(JSON.stringify(original.data))
      const group = app.data.groups.find(item => item.id === 'demo')
      group.sites.anibt.enabled = true
      Object.assign(group.sites.acgrip, { enabled: true, apiToken: 'mock' })
      app.data.animeTemplates = [{ id: 'probe', names: { zh: 'Probe' }, groupId: group.id, bgmId: 1 }]
      app.data.records = []
      app.data.settings.publishMode = 'anibt'
      store.entries = structuredClone(entries)
      store.batch = { preview: true, nyaaCategory: '1_3' }
      store.stage = 'final'
    })
    await waitFor(() => evaluate(`!!document.querySelector('[data-probe="publish-batch"]')`), 'publish batch controls')
    assert.deepEqual(await run(async ({ store, app, calls }) => {
      const pending = store.publishAll()
      store.batch.preview = false
      store.batch.nyaaCategory = '1_4'
      store.removeEntry('second')
      store.replaceEntry({ ...store.entries[0], title: 'changed' })
      document.querySelector('[data-probe="final-expand"]').click()
      await Promise.resolve()
      const locked = ['[data-publish-mode="local"]', '[data-probe="final-title-input"]', '[data-probe="publish-batch"]']
        .every(selector => document.querySelector(selector).disabled)
      await pending
      return [locked, calls.preview, app.data.records.map(record => record.preview), store.entries[0].expanded,
        store.entries[0].title, store.entries.every(entry => !entry.publishing && entry.publishOk), store.busy]
    }), [true, [[true, '1_3'], [true, '1_3']], [true, true], true, 'first', true, false])
    assert.deepEqual(await run(async ({ store, app, calls, entries }) => {
      app.data.settings.publishMode = 'local'
      app.data.records = []
      store.entries = structuredClone(entries)
      store.batch.preview = true
      const pending = store.publishAll()
      const locked = store.busy
      app.data.groups[0].sites.acgrip.apiToken = 'changed'
      await Promise.all([pending, store.publishAll()])
      app.data.groups[0].sites.acgrip.apiToken = 'mock'
      return [locked, calls.local, app.data.records.map(record => record.preview), store.busy]
    }), [true, ['first', 'second'], [false, false], false])
    await run(async ({ router, app }) => {
      app.data.settings.publishMode = 'anibt'
      await router.replace('/records')
    })
    await waitFor(() => evaluate(`!!document.querySelector('[data-probe="records-list"]')`), 'empty AniBT records')
    await evaluate(`document.querySelector('[data-publish-mode="local"]').click()`)
    await waitFor(() => evaluate(`!!document.querySelector('[data-record-anime]')`), 'local anime cover card after mode change')
    await evaluate(`document.querySelector('[data-record-anime]').click()`)
    await waitFor(() => evaluate(`document.querySelectorAll('[data-probe="record-expand"]').length === 2`), 'local records inside anime detail')
    await evaluate(`document.querySelectorAll('[data-probe="record-expand"]').forEach(button => button.click())`)
    await run(() => {
      const buttons = document.querySelectorAll('[data-retry-site="acgrip"]')
      buttons[0].click()
      buttons[0].click()
      buttons[1].click()
    })
    await waitFor(() => run(({ store }) => !store.busy && document.querySelector('main').innerText.includes('mock archive unavailable')), 'retry failure')
    assert.deepEqual(await run(({ calls, app }) => [calls.retries, calls.removed, app.data.records[0].siteResults[0].ok]), [[['acgrip']], [], true])
    await evaluate(`document.querySelector('[data-retry-site="acgrip"]').click()`)
    await waitFor(() => run(({ store, calls }) => !store.busy && calls.removed.length === 1), 'successful retry cleanup')
    assert.deepEqual(await run(({ calls, app }) => [calls.retries, calls.removed[0] === app.data.records[0].id, app.data.records[0].status]), [[['acgrip'], ['acgrip']], true, 'ok'])
    await evaluate(`document.querySelector('[data-probe="records-anime-detail"] button').click()`)
    await waitFor(() => evaluate(`!!document.querySelector('[data-records-view="list"]')`), 'records home view')
    await evaluate(`document.querySelector('[data-records-view="list"]').click()`)
    await run(({ app }) => {
      const first = app.data.records[0]
      app.data.records = Array.from({ length: 24 }, (_, index) => ({ ...first, id: `fixture-${index}` }))
    })
    const count = () => evaluate(`document.querySelectorAll('[data-record-id]').length`)
    await waitFor(async () => await count() === 20, 'first page of records')
    await evaluate(`document.querySelector('[data-probe="records-list"]').scrollTop = 100000`)
    await waitFor(async () => await count() === 24, 'remaining records')
    for (const [mode, expected] of [['anibt', 0], ['local', 20]]) {
      await evaluate(`document.querySelector('[data-publish-mode="${mode}"]').click()`)
      await waitFor(async () => await count() === expected, `record pagination after switching to ${mode}`)
    }
    console.log('OK publish batch snapshot, queue lock, mode switch and retry state')
  } finally {
    await run(async probe => {
      if (!probe) return
      const { original, app, store, router } = probe
      try {
        store.entries = original.entries
        store.batch = original.batch
        store.stage = original.stage
        app.data = original.data
        await router.replace(original.route)
      } finally {
        window.api = original.api
        delete window.publishProbe
      }
    })
  }
}
