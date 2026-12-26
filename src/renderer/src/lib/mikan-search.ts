import { reactive, watch, type WatchSource } from 'vue'
import { mergeMikanItems } from '@shared/mikan.ts'
import type { MikanSearchItem } from '@shared/types.ts'

export function useMikanSearch(kind: 'bangumi' | 'subtitleGroup', scope: WatchSource) {
  const state = reactive({
    query: '', loading: false, searched: false, error: '', hasMore: false,
    items: [] as MikanSearchItem[], publishGroups: [] as MikanSearchItem[]
  })
  let request = 0
  let page = 0

  function reset() {
    request++
    page = 0
    state.loading = state.searched = state.hasMore = false
    state.error = ''
    state.items = []
    state.publishGroups = []
  }
  watch([scope, () => state.query], reset, { flush: 'sync' })

  async function search(mode: 'first' | 'more' | 'season' = 'first') {
    if (state.loading || (mode === 'more' && !state.hasMore)) return
    if (mode === 'season') state.query = ''
    const keyword = state.query.trim()
    if (!keyword && mode !== 'season') return
    if (mode !== 'more') reset()
    const current = ++request
    state.loading = true
    state.error = ''
    try {
      const [response, groups] = await Promise.all([
        window.api.searchMikan(mode === 'season' ? 'season' : kind, keyword, page + 1),
        kind === 'subtitleGroup' && !page ? window.api.searchMikan('publishGroup', keyword) : null
      ])
      if (request !== current) return
      if (groups) state.publishGroups = groups.data ?? []
      if (response.ok) {
        state.items = mergeMikanItems(state.items, response.data ?? [])
        state.hasMore = !!response.hasMore
        page++
      }
      state.error = [...new Set([response.error, groups?.error].filter(Boolean))].join(' · ')
    } catch (error) {
      if (request === current) state.error = String(error)
    } finally {
      if (request === current) {
        state.searched = true
        state.loading = false
      }
    }
  }

  return { state, search }
}
