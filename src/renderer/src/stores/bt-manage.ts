import { defineStore } from 'pinia'
import { ref } from 'vue'
import type {
  BtDeleteSiteOutcome,
  BtManagedAnime,
  BtManageSite,
  BtSiteScanOutcome,
  BtTorrentItem,
  StoredSiteCookie
} from '@shared/types.ts'
import { toPlain } from '@shared/plain.ts'
import { collectTorrentIgnoreTokens, matchesAnimeAliases, matchesExcludeKeywords } from '@shared/bt-manage.ts'
import { deleteBtTorrentSites, scanBtAnime } from '@renderer/lib/bt-manage.ts'
import { useAppStore } from './app.ts'

/**
 * BT发布管理状态：管理扫描/刷新/删除并发状态、定时自动刷新与发布后自动刷新。
 * 持久化数据存在 app.data.btManagedAnimes 中。
 */
export const useBtManageStore = defineStore('btManage', () => {
  const app = useAppStore()
  const selectedAnimeId = ref<string | null>(null)
  const refreshingIds = ref<Record<string, boolean>>({})
  const refreshingAll = ref(false)
  const deletingKeys = ref<Record<string, boolean>>({})

  let autoTimer: ReturnType<typeof setInterval> | null = null
  const postPublishTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function syncSiteCookies(groupId: string, site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string): void {
    const group = app.data.groups.find(item => item.id === groupId)
    if (!group) return
    const account = group.sites[site]
    if (JSON.stringify(account.cookies) !== JSON.stringify(nextCookies)) {
      account.cookies = [...nextCookies]
    }
    if (userAgent && account.userAgent !== userAgent) {
      account.userAgent = userAgent
    }
  }

  function isRefreshing(animeId: string): boolean {
    return refreshingIds.value[animeId] === true
  }

  function isDeleting(animeId: string, torrentKey: string, site?: BtManageSite): boolean {
    if (site) return deletingKeys.value[`${animeId}:${torrentKey}:${site}`] === true || deletingKeys.value[`${animeId}:${torrentKey}`] === true
    return deletingKeys.value[`${animeId}:${torrentKey}`] === true
  }

  function addAnime(anime: BtManagedAnime): void {
    app.data.btManagedAnimes.unshift(anime)
  }

  function removeAnime(id: string): void {
    const idx = app.data.btManagedAnimes.findIndex(item => item.id === id)
    if (idx >= 0) app.data.btManagedAnimes.splice(idx, 1)
    if (selectedAnimeId.value === id) selectedAnimeId.value = null
  }

  function updateAnime(
    id: string,
    patch: Partial<Pick<BtManagedAnime, 'title' | 'coverUrl' | 'aliases' | 'excludeKeywords' | 'ignoredTorrentKeys' | 'groupId' | 'bgmId' | 'mikanBangumiId'>>
  ): void {
    const anime = app.data.btManagedAnimes.find(item => item.id === id)
    if (!anime) return
    Object.assign(anime, patch, { updatedAt: Date.now() })
    if (patch.excludeKeywords && patch.excludeKeywords.length > 0) {
      const excludes = patch.excludeKeywords
      anime.torrents = anime.torrents.filter(torrent => {
        if (matchesExcludeKeywords(torrent.title, excludes)) return false
        for (const rel of Object.values(torrent.sites)) {
          if (rel && matchesExcludeKeywords(rel.title, excludes)) return false
        }
        return true
      })
    }
  }

  /** 仅从本地管理列表移出指定种子并记入忽略列表，刷新时不再重新纳入（不会删除站点上的种子）。 */
  function ignoreTorrents(animeId: string, torrentKeys: string[]): void {
    const anime = app.data.btManagedAnimes.find(item => item.id === animeId)
    if (!anime || torrentKeys.length === 0) return
    const keySet = new Set(torrentKeys)
    const nextIgnored = new Set(anime.ignoredTorrentKeys)
    const remaining: BtTorrentItem[] = []
    for (const torrent of anime.torrents) {
      if (keySet.has(torrent.key)) {
        for (const token of collectTorrentIgnoreTokens(torrent)) nextIgnored.add(token)
      } else {
        remaining.push(torrent)
      }
    }
    anime.ignoredTorrentKeys = [...nextIgnored]
    anime.torrents = remaining
    anime.updatedAt = Date.now()
  }

  /** 清空手动忽略的种子记录，下次刷新时可重新扫描纳入。 */
  function clearIgnoredTorrents(animeId: string): void {
    const anime = app.data.btManagedAnimes.find(item => item.id === animeId)
    if (!anime || anime.ignoredTorrentKeys.length === 0) return
    anime.ignoredTorrentKeys = []
    anime.updatedAt = Date.now()
  }

  function cleanupDeleted(animeId: string): void {
    const anime = app.data.btManagedAnimes.find(item => item.id === animeId)
    if (!anime) return
    anime.torrents = anime.torrents.filter(item =>
      Object.values(item.sites).some(rel => rel?.status === 'active')
    )
    anime.updatedAt = Date.now()
  }

  async function previewScan(params: {
    groupId: string
    title: string
    aliases: string[]
    excludeKeywords?: string[]
    ignoredTorrentKeys?: string[]
    bgmId: number | null
    onSiteProgress?: (outcome: BtSiteScanOutcome) => void
  }) {
    const group = app.data.groups.find(item => item.id === params.groupId)
    if (!group) throw new Error('发布组不存在')
    return scanBtAnime({
      group: toPlain(group),
      title: params.title,
      aliases: params.aliases,
      excludeKeywords: params.excludeKeywords ?? [],
      ignoredTorrentKeys: params.ignoredTorrentKeys ?? [],
      bgmId: params.bgmId,
      existingTorrents: [],
      rules: toPlain(app.data.settings.subtitleDetect.rules),
      interactive: true,
      onSiteProgress: params.onSiteProgress,
      onCookiesUpdated: (site, nextCookies, ua) => syncSiteCookies(group.id, site, nextCookies, ua)
    })
  }

  async function refreshAnime(animeId: string, opts: { interactive?: boolean } = {}): Promise<void> {
    if (refreshingIds.value[animeId]) return
    const anime = app.data.btManagedAnimes.find(item => item.id === animeId)
    if (!anime) return
    const group = app.data.groups.find(item => item.id === anime.groupId)
    if (!group) {
      anime.siteErrors = { anibt: '绑定的发布组已不存在，请在番剧编辑中重新选择发布组' }
      return
    }
    refreshingIds.value[animeId] = true
    try {
      const summary = await scanBtAnime({
        group: toPlain(group),
        title: anime.title,
        aliases: [...anime.aliases],
        excludeKeywords: [...anime.excludeKeywords],
        ignoredTorrentKeys: [...anime.ignoredTorrentKeys],
        bgmId: anime.bgmId,
        existingTorrents: toPlain(anime.torrents),
        rules: toPlain(app.data.settings.subtitleDetect.rules),
        interactive: opts.interactive !== false,
        onCookiesUpdated: (site, nextCookies, ua) => syncSiteCookies(group.id, site, nextCookies, ua)
      })
      const current = app.data.btManagedAnimes.find(item => item.id === animeId)
      if (!current) return
      current.torrents = summary.torrents
      current.siteErrors = summary.siteErrors
      current.lastSyncedAt = Date.now()
      current.updatedAt = Date.now()
    } finally {
      delete refreshingIds.value[animeId]
    }
  }

  async function refreshAll(opts: { interactive?: boolean } = {}): Promise<void> {
    if (refreshingAll.value) return
    refreshingAll.value = true
    try {
      const ids = app.data.btManagedAnimes.map(item => item.id)
      for (const id of ids) {
        await refreshAnime(id, opts)
      }
    } finally {
      refreshingAll.value = false
    }
  }

  async function deleteTorrentSites(
    animeId: string,
    torrentKey: string,
    sites: BtManageSite[]
  ): Promise<BtDeleteSiteOutcome[]> {
    const anime = app.data.btManagedAnimes.find(item => item.id === animeId)
    if (!anime) return []
    const group = app.data.groups.find(item => item.id === anime.groupId)
    if (!group) return sites.map(site => ({ site, ok: false, error: '绑定的发布组不存在' }))
    const torrent = anime.torrents.find(item => item.key === torrentKey)
    if (!torrent) return []

    const lockKey = sites.length === 1 ? `${animeId}:${torrentKey}:${sites[0]}` : `${animeId}:${torrentKey}`
    if (deletingKeys.value[lockKey]) return []
    deletingKeys.value[lockKey] = true
    try {
      const outcomes = await deleteBtTorrentSites(
        toPlain(group),
        toPlain(torrent),
        sites,
        (site, nextCookies, ua) => syncSiteCookies(group.id, site, nextCookies, ua)
      )
      // 替换引用后按 ID 重新查找，避免写入旧引用
      const currentAnime = app.data.btManagedAnimes.find(item => item.id === animeId)
      const currentTorrent: BtTorrentItem | undefined = currentAnime?.torrents.find(item => item.key === torrentKey)
      if (currentAnime && currentTorrent) {
        const now = Date.now()
        for (const outcome of outcomes) {
          const rel = currentTorrent.sites[outcome.site]
          if (!rel) continue
          if (outcome.ok) {
            rel.status = 'deleted'
            rel.deletedAt = now
            rel.lastError = undefined
          } else {
            rel.lastError = outcome.error || '删除失败'
          }
        }
        currentAnime.updatedAt = now
      }
      return outcomes
    } finally {
      delete deletingKeys.value[lockKey]
    }
  }

  /** 发布成功后延迟 5 秒静默刷新匹配的已管理番剧。 */
  function schedulePostPublishRefresh(match: {
    groupId: string
    bgmId: number | null
    animeTemplateId: string
    title: string
  }): void {
    const targets = app.data.btManagedAnimes.filter(anime => {
      if (anime.groupId !== match.groupId) return false
      if (matchesExcludeKeywords(match.title, anime.excludeKeywords)) return false
      if (match.animeTemplateId && anime.animeTemplateId === match.animeTemplateId) return true
      if (match.bgmId && anime.bgmId === match.bgmId) return true
      return matchesAnimeAliases(match.title, [anime.title, ...anime.aliases])
    })
    for (const anime of targets) {
      const prev = postPublishTimers.get(anime.id)
      if (prev) clearTimeout(prev)
      postPublishTimers.set(anime.id, setTimeout(() => {
        postPublishTimers.delete(anime.id)
        void refreshAnime(anime.id, { interactive: false }).catch(() => undefined)
      }, 5000))
    }
  }

  async function runAutoRefreshTick(): Promise<void> {
    if (!app.loaded || refreshingAll.value) return
    const minutes = app.data.settings.btManageAutoRefreshMinutes
    if (!minutes || minutes <= 0) return
    const intervalMs = minutes * 60 * 1000
    const now = Date.now()
    const due = app.data.btManagedAnimes
      .filter(anime => !isRefreshing(anime.id) && now - (anime.lastSyncedAt ?? 0) >= intervalMs)
      .map(anime => anime.id)
    for (const id of due) {
      await refreshAnime(id, { interactive: false }).catch(() => undefined)
    }
  }

  function startAutoRefreshLoop(): () => void {
    if (autoTimer) clearInterval(autoTimer)
    autoTimer = setInterval(() => {
      void runAutoRefreshTick()
    }, 60_000)
    return () => {
      if (autoTimer) {
        clearInterval(autoTimer)
        autoTimer = null
      }
      for (const timer of postPublishTimers.values()) clearTimeout(timer)
      postPublishTimers.clear()
    }
  }

  return {
    selectedAnimeId,
    refreshingIds,
    refreshingAll,
    deletingKeys,
    isRefreshing,
    isDeleting,
    addAnime,
    removeAnime,
    updateAnime,
    ignoreTorrents,
    clearIgnoredTorrents,
    cleanupDeleted,
    previewScan,
    refreshAnime,
    refreshAll,
    deleteTorrentSites,
    schedulePostPublishRefresh,
    startAutoRefreshLoop
  }
})
