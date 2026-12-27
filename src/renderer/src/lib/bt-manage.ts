import { Network } from '../mygo.ts'
import type {
  BtDeleteSiteOutcome,
  BtManageSite,
  BtScanSummary,
  BtSiteRelease,
  BtSiteScanOutcome,
  BtTorrentItem,
  GroupAccount,
  SiteAccountConfig,
  StoredSiteCookie,
  SubtitleDetectRule
} from '@shared/types.ts'
import { BT_MANAGE_SITES } from '@shared/types.ts'
import { DMHY_ORIGINS } from '@shared/dmhy.ts'
import { isSiteManageScanReady, normalizeAcgripApiBase, normalizeAcgripToken, SITE_URLS, siteManageDeleteError } from '@shared/sites.ts'
import {
  formatAcgripErrorDetail,
  isReleaseIgnored,
  isTorrentIgnored,
  matchesAnimeAliases,
  matchesExcludeKeywords,
  mergeScannedTorrents,
  parseAcgnxDataHtml,
  parseAcgripMeResponse,
  parseAcgripPublicPostsResponse,
  parseAnibtGroupsResponse,
  parseAnibtRssXml,
  parseBangumiMoeTorrents,
  parseDmhyDeleteConfirmForm,
  parseDmhyMlistHtml,
  parseMikanAntiforgeryToken,
  parseMikanManageHtml,
  parseNyaaEditHtml,
  parseNyaaUserHtml,
  pickSearchKeywords
} from '@shared/bt-manage.ts'
import { anibtGroupMe, cookies, credentials, delay, deletion, ok, withSavedDmhyAccount } from './services.ts'

export interface ScanBtAnimeParams {
  group: GroupAccount
  title: string
  aliases: string[]
  excludeKeywords?: string[]
  ignoredTorrentKeys?: string[]
  bgmId: number | null
  existingTorrents?: BtTorrentItem[]
  rules: SubtitleDetectRule[]
  interactive: boolean
  onSiteProgress?: (outcome: BtSiteScanOutcome) => void
  onCookiesUpdated?: (site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string) => void
}

function dedupeReleases(list: BtSiteRelease[]): BtSiteRelease[] {
  const map = new Map<string, BtSiteRelease>()
  for (const item of list) {
    const key = item.remoteId || item.infoHash || item.title
    if (!map.has(key)) map.set(key, item)
  }
  return [...map.values()]
}

function effectiveAliases(title: string, aliases: string[]): string[] {
  return [...new Set([title, ...aliases].map(item => item.trim()).filter(Boolean))]
}

async function scanAnibt(
  group: GroupAccount,
  bgmId: number | null,
  aliases: string[]
): Promise<BtSiteScanOutcome> {
  const account = group.sites.anibt
  if (!isSiteManageScanReady('anibt', account)) {
    return { site: 'anibt', ok: true, skipped: true, releases: [] }
  }
  try {
    let slug = account.slug.trim()
    if (!slug && account.apiKey.trim()) {
      const me = await anibtGroupMe(account.apiKey)
      if (me.ok && me.data?.slug) slug = me.data.slug
    }
    const collected: BtSiteRelease[] = []
    if (bgmId && bgmId > 0) {
      if (slug) {
        const rssReply = await Network.query('anibtRssAnime', `${bgmId}|${slug}`, '', 0)
        if (ok(rssReply)) collected.push(...parseAnibtRssXml(rssReply.text))
      }
      const groupsReply = await Network.query('anibtGroups', String(bgmId), '', 0)
      if (ok(groupsReply)) {
        try {
          const parsed = JSON.parse(groupsReply.text)
          collected.push(...parseAnibtGroupsResponse(parsed, slug, group.name))
        } catch {
          // ignore malformed JSON if RSS already succeeded
        }
      } else if (!collected.length && groupsReply.status !== 404) {
        return { site: 'anibt', ok: false, releases: [], error: `AniBT 查询失败（HTTP ${groupsReply.status}）` }
      }
    } else if (slug) {
      const rssReply = await Network.query('anibtRssGroup', slug, '', 0)
      if (!ok(rssReply)) {
        return { site: 'anibt', ok: false, releases: [], error: `AniBT RSS 查询失败（HTTP ${rssReply.status}）` }
      }
      collected.push(...parseAnibtRssXml(rssReply.text).filter(item => matchesAnimeAliases(item.title, aliases)))
    } else {
      return { site: 'anibt', ok: false, releases: [], error: '无法确定 AniBT 字幕组 Slug，请在站点账号中点击“检查”' }
    }
    return { site: 'anibt', ok: true, releases: dedupeReleases(collected) }
  } catch (error) {
    return { site: 'anibt', ok: false, releases: [], error: String(error) }
  }
}

async function fetchMikanAll(groupId: string, account: SiteAccountConfig): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady('mikan', account)) {
    return { site: 'mikan', ok: true, skipped: true, releases: [] }
  }
  try {
    await Network.seed(groupId, 'mikan', account.cookies)
    const collected: BtSiteRelease[] = []
    let page = 1
    for (let round = 0; round < 10; round++) {
      const path = page === 1 ? '/Home/ManagePublish' : `/Home/ManagePublish?page=${page}`
      const reply = await Network.manageFetch(groupId, 'mikan', credentials(account), path)
      if (reply.status === 302 || reply.status === 401 || reply.status === 403) {
        if (round === 0) return { site: 'mikan', ok: false, releases: [], needsLogin: true, error: '蜜柑登录已失效，请在站点账号中重新登录' }
        break
      }
      if (!ok(reply)) {
        if (round === 0) return { site: 'mikan', ok: false, releases: [], error: `蜜柑发布管理加载失败（HTTP ${reply.status}）` }
        break
      }
      const parsed = parseMikanManageHtml(reply.text)
      if (round === 0 && !parsed.loggedIn) {
        return { site: 'mikan', ok: false, releases: [], needsLogin: true, error: '蜜柑登录已失效，请在站点账号中重新登录' }
      }
      collected.push(...parsed.releases)
      if (!parsed.nextPage || parsed.nextPage <= page) break
      page = parsed.nextPage
    }
    return { site: 'mikan', ok: true, releases: dedupeReleases(collected) }
  } catch (error) {
    return { site: 'mikan', ok: false, releases: [], error: String(error) }
  }
}

function parseNyaaProfileUsername(html: string): string {
  const fromDropdown = html.match(/href=["']\/user\/([^/"'#?]+)["']/i)?.[1]
  if (fromDropdown) return decodeURIComponent(fromDropdown)
  const fromTitle = html.match(/<h1[^>]*>\s*([^<\n]+?)'s Profile/i)?.[1]
  return fromTitle?.trim() ?? ''
}

async function scanNyaa(
  groupId: string,
  account: SiteAccountConfig,
  title: string,
  aliases: string[]
): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady('nyaa', account)) {
    return { site: 'nyaa', ok: true, skipped: true, releases: [] }
  }
  try {
    if (account.cookies.length > 0) await Network.seed(groupId, 'nyaa', account.cookies)
    let username = account.username.trim()
    if (!username && account.cookies.length > 0) {
      const profile = await Network.manageFetch(groupId, 'nyaa', credentials(account), '/profile')
      if (profile.status === 200) username = parseNyaaProfileUsername(profile.text)
    }
    if (!username) {
      return { site: 'nyaa', ok: false, releases: [], needsLogin: true, error: '无法确定 Nyaa 用户名，请在站点账号中填写用户名或重新网页登录' }
    }
    const userPath = `/user/${encodeURIComponent(username)}`
    const keywords = pickSearchKeywords(title, aliases, 4)
    const collected: BtSiteRelease[] = []

    // 先按关键词搜索（清洗标点以适配 Nyaa 搜索分词，每关键词最多 5 页），再补扫最近 3 页（225 条）避免标点或译名差异漏掉
    for (const rawKeyword of keywords) {
      const keyword = rawKeyword.replace(/[，。、：！？/【】[\]()（）·]+/g, ' ').replace(/\s+/g, ' ').trim()
      if (!keyword) continue
      for (let page = 1; page <= 5; page++) {
        const query = `?q=${encodeURIComponent(keyword)}&p=${page}`
        const reply = await Network.manageFetch(groupId, 'nyaa', credentials(account), userPath + query)
        if (!ok(reply)) {
          if (reply.status === 404) return { site: 'nyaa', ok: false, releases: [], error: `未找到 Nyaa 用户 ${username}` }
          return { site: 'nyaa', ok: false, releases: [], error: `Nyaa 列表加载失败（HTTP ${reply.status}）` }
        }
        const parsed = parseNyaaUserHtml(reply.text)
        collected.push(...parsed.releases)
        if (!parsed.hasNextPage || parsed.releases.length === 0) break
      }
    }
    for (let page = 1; page <= 3; page++) {
      const recentReply = await Network.manageFetch(groupId, 'nyaa', credentials(account), `${userPath}?p=${page}`)
      if (!ok(recentReply)) break
      const parsed = parseNyaaUserHtml(recentReply.text)
      collected.push(...parsed.releases)
      if (!parsed.hasNextPage || parsed.releases.length === 0) break
    }

    const matched = dedupeReleases(collected).filter(item => matchesAnimeAliases(item.title, aliases))
    if (matched.length === 0 && account.cookies.length === 0 && account.anonymous) {
      return {
        site: 'nyaa',
        ok: false,
        releases: [],
        needsLogin: true,
        error: 'Nyaa 已开启匿名发布，需先在站点账号中通过“打开网页登录”保存 Cookie 才能扫描匿名种子'
      }
    }
    return { site: 'nyaa', ok: true, releases: matched }
  } catch (error) {
    return { site: 'nyaa', ok: false, releases: [], error: String(error) }
  }
}

async function scanDmhy(
  groupId: string,
  account: SiteAccountConfig,
  title: string,
  aliases: string[]
): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady('dmhy', account)) {
    return { site: 'dmhy', ok: true, skipped: true, releases: [] }
  }
  try {
    return await withSavedDmhyAccount(groupId, account, async () => {
      const keywords = pickSearchKeywords(title, aliases, 4)
      let activeOrigin = ''
      let activeScope: 'team' | 'personal' = 'team'
      let baseReleases: BtSiteRelease[] = []
      let baseHasNextPage = false
      let lastError = ''

      for (const origin of DMHY_ORIGINS) {
        const teamUrl = `${origin}/topics/mlist/scope/team`
        const teamReply = await Network.manageFetch(groupId, 'dmhy', credentials(account), teamUrl)
        const teamParsed = parseDmhyMlistHtml(teamReply.text, origin, 'team')
        if (teamParsed.isChallenge) {
          lastError = '动漫花园触发了人机验证，请在站点账号中通过“打开网页登录”完成验证'
          continue
        }
        if (teamParsed.isLoginPage) {
          lastError = '动漫花园登录已失效，请在站点账号中重新登录'
          continue
        }
        if (ok(teamReply) && teamParsed.releases.length > 0) {
          activeOrigin = origin
          activeScope = 'team'
          baseReleases = teamParsed.releases
          baseHasNextPage = teamParsed.hasNextPage
          break
        }
        // 默认团队发布，无团队发布则回落到个人发布
        const personalUrl = `${origin}/topics/mlist`
        const personalReply = await Network.manageFetch(groupId, 'dmhy', credentials(account), personalUrl)
        const personalParsed = parseDmhyMlistHtml(personalReply.text, origin, 'personal')
        if (personalParsed.isChallenge) {
          lastError = '动漫花园触发了人机验证，请在站点账号中通过“打开网页登录”完成验证'
          continue
        }
        if (personalParsed.isLoginPage) {
          lastError = '动漫花园登录已失效，请在站点账号中重新登录'
          continue
        }
        if (ok(personalReply)) {
          activeOrigin = origin
          activeScope = 'personal'
          baseReleases = personalParsed.releases
          baseHasNextPage = personalParsed.hasNextPage
          break
        }
        lastError = `动漫花园列表加载失败（HTTP ${personalReply.status}）`
      }

      if (!activeOrigin) {
        return {
          site: 'dmhy',
          ok: false,
          releases: [],
          needsLogin: /登录已失效/.test(lastError),
          needsVerification: /人机验证/.test(lastError),
          error: lastError || '无法访问动漫花园发布列表'
        }
      }

      const collected: BtSiteRelease[] = [...baseReleases]
      const basePath = activeScope === 'team' ? '/topics/mlist/scope/team' : '/topics/mlist'

      // 顺序补扫最近分页（至少 3 页，若连续命中当前番剧则继续翻页至最多 8 页，避免服务端关键词漏简繁/标点）
      if (baseHasNextPage) {
        let sawMatch = baseReleases.some(item => matchesAnimeAliases(item.title, aliases))
        let emptyStreak = sawMatch ? 0 : 1
        for (let page = 2; page <= 8; page++) {
          if (page > 3 && (!sawMatch || emptyStreak >= 2)) break
          const reply = await Network.manageFetch(groupId, 'dmhy', credentials(account), `${activeOrigin}${basePath}/page/${page}`)
          if (!ok(reply)) break
          const parsed = parseDmhyMlistHtml(reply.text, activeOrigin, activeScope)
          if (parsed.isLoginPage || parsed.isChallenge) break
          collected.push(...parsed.releases)
          const pageMatched = parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
          if (pageMatched) {
            sawMatch = true
            emptyStreak = 0
          } else {
            emptyStreak++
          }
          if (!parsed.hasNextPage || parsed.releases.length === 0) break
        }
      }

      for (const keyword of keywords) {
        for (let page = 1; page <= 5; page++) {
          const path = page === 1
            ? `${basePath}?keyword=${encodeURIComponent(keyword)}`
            : `${basePath}/page/${page}?keyword=${encodeURIComponent(keyword)}`
          const reply = await Network.manageFetch(groupId, 'dmhy', credentials(account), activeOrigin + path)
          if (!ok(reply)) break
          const parsed = parseDmhyMlistHtml(reply.text, activeOrigin, activeScope)
          if (parsed.isLoginPage || parsed.isChallenge) break
          collected.push(...parsed.releases)
          if (!parsed.hasNextPage || parsed.releases.length === 0) break
        }
      }

      const matched = dedupeReleases(collected).filter(item => matchesAnimeAliases(item.title, aliases))
      return { site: 'dmhy', ok: true, releases: matched }
    })
  } catch (error) {
    return { site: 'dmhy', ok: false, releases: [], error: String(error) }
  }
}

async function scanBangumiMoe(
  groupId: string,
  account: SiteAccountConfig,
  title: string,
  aliases: string[]
): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady('bangumiMoe', account)) {
    return { site: 'bangumiMoe', ok: true, skipped: true, releases: [] }
  }
  try {
    await Network.seed(groupId, 'bangumiMoe', account.cookies)
    // 默认扫描团队发布，若账号未加入团队则回落到个人发布
    let scope: 'team' | 'personal' = 'personal'
    let teamId = ''
    let uploaderId = ''
    const teamReply = await Network.manageFetch(groupId, 'bangumiMoe', credentials(account), '/api/team/myteam')
    if (teamReply.status === 401 || teamReply.status === 403) {
      return { site: 'bangumiMoe', ok: false, releases: [], needsLogin: true, error: '萌番组登录已失效，请在站点账号中重新登录' }
    }
    if (ok(teamReply)) {
      try {
        const list = JSON.parse(teamReply.text) as Array<{ _id?: string; name?: string }>
        if (Array.isArray(list) && list.length > 0) {
          const chosen = (account.identityName ? list.find(item => item.name === account.identityName) : list[0]) ?? list[0]
          if (chosen?._id) {
            teamId = chosen._id
            scope = 'team'
          }
        }
      } catch {
        // fall back to personal
      }
    }
    if (scope === 'personal') {
      const sessionReply = await Network.manageFetch(groupId, 'bangumiMoe', credentials(account), '/api/user/session')
      if (sessionReply.status === 401 || sessionReply.status === 403) {
        return { site: 'bangumiMoe', ok: false, releases: [], needsLogin: true, error: '萌番组登录已失效，请在站点账号中重新登录' }
      }
      if (ok(sessionReply)) {
        try {
          const user = JSON.parse(sessionReply.text) as { _id?: string }
          if (typeof user?._id === 'string') uploaderId = user._id
        } catch {
          // ignore
        }
      }
    }

    const collected: BtSiteRelease[] = []
    // 1) 顺序扫最近 4 页（120 条）；若持续命中当前番剧则顺延追扫至最多 12 页
    let sawMatch = false
    let emptyStreak = 0
    for (let page = 1; page <= 12; page++) {
      if (page > 4 && (!sawMatch || emptyStreak >= 2)) break
      const path = scope === 'team'
        ? `/api/torrent/team?team_id=${encodeURIComponent(teamId)}&p=${page}`
        : `/api/torrent/my?p=${page}`
      const reply = await Network.manageFetch(groupId, 'bangumiMoe', credentials(account), path)
      if (reply.status === 401 || reply.status === 403) {
        return { site: 'bangumiMoe', ok: false, releases: [], needsLogin: true, error: '萌番组登录已失效，请在站点账号中重新登录' }
      }
      if (!ok(reply)) {
        if (page === 1) return { site: 'bangumiMoe', ok: false, releases: [], error: `萌番组列表加载失败（HTTP ${reply.status}）` }
        break
      }
      let body: unknown
      try { body = JSON.parse(reply.text) } catch { break }
      const parsed = parseBangumiMoeTorrents(body, scope)
      collected.push(...parsed.releases)
      if (parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))) {
        sawMatch = true
        emptyStreak = 0
      } else {
        emptyStreak++
      }
      if (page >= parsed.pageCount || parsed.rawCount === 0) break
    }

    // 2) 调用萌番组 v2 搜索接口补扫历史旧番（覆盖超过近期列表页数的早期发布），严格按 team_id / uploader_id 过滤只留本组发布
    const searchFilter = scope === 'team'
      ? (teamId ? { teamId } : null)
      : (uploaderId ? { uploaderId } : null)
    if (searchFilter) {
      const keywords = pickSearchKeywords(title, aliases, 4)
      for (const keyword of keywords) {
        const seenRaw = new Set<string>()
        for (let page = 1; page <= 6; page++) {
          const path = `/api/v2/torrent/search?query=${encodeURIComponent(keyword)}&p=${page}`
          const reply = await Network.manageFetch(groupId, 'bangumiMoe', credentials(account), path)
          if (!ok(reply)) break
          let body: unknown
          try { body = JSON.parse(reply.text) } catch { break }
          const parsed = parseBangumiMoeTorrents(body, scope, searchFilter)
          if (parsed.rawCount === 0) break
          const freshCount = parsed.rawIds.filter(id => !seenRaw.has(id)).length
          if (freshCount === 0) break
          for (const id of parsed.rawIds) seenRaw.add(id)
          collected.push(...parsed.releases)
          if (parsed.totalCount !== null ? seenRaw.size >= parsed.totalCount : page >= parsed.pageCount) break
        }
      }
    }

    const matched = dedupeReleases(collected).filter(item => matchesAnimeAliases(item.title, aliases))
    return { site: 'bangumiMoe', ok: true, releases: matched }
  } catch (error) {
    return { site: 'bangumiMoe', ok: false, releases: [], error: String(error) }
  }
}

function pageFingerprint(releases: BtSiteRelease[]): string {
  return releases.map(item => item.remoteId || item.infoHash || item.title).sort().join('|')
}

async function scanAcgnx(
  groupId: string,
  site: 'acgnxAsia' | 'acgnxGlobal',
  account: SiteAccountConfig,
  title: string,
  aliases: string[],
  interactive: boolean,
  onCookiesUpdated?: (site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string) => void
): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady(site, account)) {
    return { site, ok: true, skipped: true, releases: [] }
  }
  try {
    await Network.seed(groupId, site, account.cookies)
    const origin = SITE_URLS[site]
    const keywords = pickSearchKeywords(title, aliases, 4)

    const fetchAcgnxPages = async (paths: string[]) => {
      const res = await Network.acgnxWebList(groupId, site, paths, interactive)
      if (res.userAgent || res.ok) {
        const nextCookies = await cookies(groupId, site).catch(() => account.cookies)
        if (nextCookies.length) onCookiesUpdated?.(site, nextCookies, res.userAgent || account.userAgent)
      }
      return res
    }

    // 先检查团队列表第 1 页（默认团队优先，无团队发布再回落个人）
    const probe = await fetchAcgnxPages(['/user.php?o=data&type=team'])
    if (!probe.ok) {
      return {
        site,
        ok: false,
        releases: [],
        needsLogin: probe.needsLogin,
        needsVerification: probe.needsVerification,
        error: probe.error || '末日动漫列表加载失败'
      }
    }

    const teamPage = probe.pages[0]
    const teamParsed = teamPage ? parseAcgnxDataHtml(teamPage.html, site, origin, 'team') : null
    let scope: 'team' | 'personal' = 'team'
    const collected: BtSiteRelease[] = []
    let page1HasNext = false
    let page1Matched = false
    let page1Fp = ''

    if (teamParsed && teamParsed.releases.length > 0) {
      scope = 'team'
      collected.push(...teamParsed.releases)
      page1HasNext = teamParsed.hasNextPage
      page1Matched = teamParsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
      page1Fp = pageFingerprint(teamParsed.releases)
    } else {
      scope = 'personal'
    }

    const scopeSuffix = scope === 'team' ? '&type=team' : ''
    const extraPaths: string[] = []
    const keywordPathToKw = new Map<string, string>()

    if (scope === 'personal') {
      extraPaths.push('/user.php?o=data')
      extraPaths.push('/user.php?o=data&page=2')
    } else if (page1HasNext) {
      // 补扫第 2 页（若第 1 页已命中该番则顺带扫第 3 页，覆盖跨页的早期集数）
      extraPaths.push(`/user.php?o=data${scopeSuffix}&page=2`)
      if (page1Matched) extraPaths.push(`/user.php?o=data${scopeSuffix}&page=3`)
    }
    for (const keyword of keywords) {
      const path = `/user.php?o=data${scopeSuffix}&keyword=${encodeURIComponent(keyword)}`
      extraPaths.push(path)
      keywordPathToKw.set(path, keyword)
    }

    const paginatedKeywords: string[] = []
    let lastUnfilteredPage = scope === 'personal' ? 2 : (page1HasNext ? (page1Matched ? 3 : 2) : 1)
    let continueUnfiltered = false

    if (extraPaths.length > 0) {
      const res = await fetchAcgnxPages(extraPaths)
      if (!res.ok) {
        return {
          site,
          ok: false,
          releases: [],
          needsLogin: res.needsLogin,
          needsVerification: res.needsVerification,
          error: res.error || '末日动漫分页/关键词扫描失败'
        }
      }
      for (let i = 0; i < res.pages.length; i++) {
        const page = res.pages[i]
        const requestedPath = extraPaths[i] ?? page.path
        const parsed = parseAcgnxDataHtml(page.html, site, origin, scope)
        collected.push(...parsed.releases)
        if (scope === 'personal' && requestedPath === '/user.php?o=data') {
          page1Fp = pageFingerprint(parsed.releases)
          page1Matched = parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
        }
        const kw = keywordPathToKw.get(requestedPath)
        if (kw) {
          // 仅当关键词结果本身有下一页且并非返回未过滤的第 1 页时，再追扫第 2~4 页（适配 24+ 集半年番）
          const fp = pageFingerprint(parsed.releases)
          const hasMatch = parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
          if (parsed.hasNextPage && hasMatch && (!page1Fp || fp !== page1Fp)) {
            paginatedKeywords.push(kw)
          }
        } else if (requestedPath.includes(`page=${lastUnfilteredPage}`)) {
          const hasMatch = parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
          if (hasMatch && parsed.hasNextPage) continueUnfiltered = true
        }
      }
    }

    // 若最新扫到的列表页仍有命中，继续顺序向后追页（最多到第 8 页）
    if (continueUnfiltered) {
      let emptyStreak = 0
      for (let startPage = lastUnfilteredPage + 1; startPage <= 8 && emptyStreak < 2; startPage += 2) {
        const batch = [startPage, startPage + 1].filter(p => p <= 8)
        const paths = batch.map(p => `/user.php?o=data${scopeSuffix}&page=${p}`)
        const res = await fetchAcgnxPages(paths)
        if (!res.ok) break
        let reachedEnd = false
        for (const page of res.pages) {
          const parsed = parseAcgnxDataHtml(page.html, site, origin, scope)
          collected.push(...parsed.releases)
          const hasMatch = parsed.releases.some(item => matchesAnimeAliases(item.title, aliases))
          if (hasMatch) emptyStreak = 0
          else emptyStreak++
          if (!parsed.hasNextPage || parsed.releases.length === 0) {
            reachedEnd = true
            break
          }
        }
        if (reachedEnd) break
      }
    }

    // 若关键词结果超过单页 30 条，按需追扫第 2~5 页（先扫 2~3 页，有下一页再扫 4~5 页）
    for (const kw of paginatedKeywords.slice(0, 2)) {
      let needMore = true
      for (const batch of [[2, 3], [4, 5]]) {
        if (!needMore) break
        const followPaths = batch.map(p => `/user.php?o=data${scopeSuffix}&page=${p}&keyword=${encodeURIComponent(kw)}`)
        const res = await fetchAcgnxPages(followPaths)
        if (!res.ok) break
        needMore = false
        for (const page of res.pages) {
          const parsed = parseAcgnxDataHtml(page.html, site, origin, scope)
          collected.push(...parsed.releases)
          needMore = parsed.hasNextPage && parsed.releases.length > 0
          if (!needMore) break
        }
      }
    }

    const matched = dedupeReleases(collected).filter(item => matchesAnimeAliases(item.title, aliases))
    return { site, ok: true, releases: matched }
  } catch (error) {
    return { site, ok: false, releases: [], error: String(error) }
  }
}

async function scanAcgrip(
  group: GroupAccount,
  account: SiteAccountConfig,
  title: string,
  aliases: string[]
): Promise<BtSiteScanOutcome> {
  if (!isSiteManageScanReady('acgrip', account)) {
    return { site: 'acgrip', ok: true, skipped: true, releases: [] }
  }
  try {
    const auth = {
      ...credentials(account),
      apiToken: normalizeAcgripToken(account.apiToken),
      apiUrl: normalizeAcgripApiBase(account.apiUrl)
    }
    const meReply = await Network.manageFetch(group.id, 'acgrip', auth, '/me')
    if (meReply.status === 401 || meReply.status === 403) {
      return { site: 'acgrip', ok: false, releases: [], needsLogin: true, error: 'ACG.RIP API Token 无效，请在站点账号中检查' }
    }
    if (!ok(meReply)) {
      const detail = formatAcgripErrorDetail(meReply.text)
      return { site: 'acgrip', ok: false, releases: [], error: `ACG.RIP 身份查询失败（HTTP ${meReply.status}${detail ? `：${detail}` : ''}）` }
    }
    let meBody: unknown
    try { meBody = JSON.parse(meReply.text) } catch {
      return { site: 'acgrip', ok: false, releases: [], error: 'ACG.RIP 返回了非预期的用户信息' }
    }
    const me = parseAcgripMeResponse(meBody)
    if (!me) {
      return { site: 'acgrip', ok: false, releases: [], error: '无法解析 ACG.RIP 账号信息' }
    }

    const fetchPublicPage = async (query: string, scope: 'team' | 'personal'): Promise<BtSiteRelease[] | null> => {
      const reply = await Network.manageFetch(group.id, 'acgrip', auth, `/api/public/posts?${query}`)
      if (!ok(reply)) return null
      try {
        return parseAcgripPublicPostsResponse(JSON.parse(reply.text), scope)
      } catch {
        return null
      }
    }

    // 默认优先扫描团队发布，若无团队或团队列表为空则回落到个人发布
    let scope: 'team' | 'personal' = 'personal'
    let scopeParam = `user_id=${me.id}`
    let page1: BtSiteRelease[] = []

    const wantedName = account.identityName.trim()
    const pickedTeam = (wantedName
      ? (me.teams.find(t => t.name === wantedName) ?? me.teams.find(t => t.name.toLowerCase() === wantedName.toLowerCase()))
      : undefined)
      ?? (account.publishGroupId ? me.teams.find(t => t.id === account.publishGroupId) : undefined)
      ?? (group.name ? me.teams.find(t => t.name.toLowerCase() === group.name.trim().toLowerCase()) : undefined)
      ?? me.teams[0]

    if (pickedTeam) {
      const teamPage1 = await fetchPublicPage(`team_id=${pickedTeam.id}&order=time&page=1`, 'team')
      if (teamPage1 && teamPage1.length > 0) {
        scope = 'team'
        scopeParam = `team_id=${pickedTeam.id}`
        page1 = teamPage1
      }
    }
    if (scope === 'personal') {
      const personalPage1 = await fetchPublicPage(`user_id=${me.id}&order=time&page=1`, 'personal')
      if (personalPage1 === null) {
        return { site: 'acgrip', ok: false, releases: [], error: 'ACG.RIP 公开列表加载失败' }
      }
      page1 = personalPage1
    }

    const collected: BtSiteRelease[] = [...page1]
    const seenRecent = new Set(page1.map(item => item.remoteId))
    let sawMatch = page1.some(item => matchesAnimeAliases(item.title, aliases))
    let emptyStreak = sawMatch ? 0 : 1

    // 顺序补扫最近分页（至少 3 页，若连续命中则顺延至最多 8 页）
    for (let page = 2; page <= 8; page++) {
      if (page > 3 && (!sawMatch || emptyStreak >= 2)) break
      const rows = await fetchPublicPage(`${scopeParam}&order=time&page=${page}`, scope)
      if (!rows || rows.length === 0) break
      const fresh = rows.filter(item => !seenRecent.has(item.remoteId))
      if (fresh.length === 0) break
      for (const item of fresh) seenRecent.add(item.remoteId)
      collected.push(...fresh)
      if (fresh.some(item => matchesAnimeAliases(item.title, aliases))) {
        sawMatch = true
        emptyStreak = 0
      } else {
        emptyStreak++
      }
    }

    // 关键词检索补扫更早期剧集（每个关键词最多 5 页，无新增 ID 即停止）
    const keywords = pickSearchKeywords(title, aliases, 4)
    for (const keyword of keywords) {
      const seenKw = new Set<string>()
      for (let page = 1; page <= 5; page++) {
        const rows = await fetchPublicPage(`${scopeParam}&order=time&term=${encodeURIComponent(keyword)}&page=${page}`, scope)
        if (!rows || rows.length === 0) break
        const fresh = rows.filter(item => !seenKw.has(item.remoteId))
        if (fresh.length === 0) break
        for (const item of fresh) seenKw.add(item.remoteId)
        collected.push(...fresh)
      }
    }

    const matched = dedupeReleases(collected).filter(item => matchesAnimeAliases(item.title, aliases))
    return { site: 'acgrip', ok: true, releases: matched }
  } catch (error) {
    return { site: 'acgrip', ok: false, releases: [], error: String(error) }
  }
}

/** 扫描一个番剧在全部已配置 BT 站点上的已发布种子（含蜜柑繁转简 infoHash 联动）。 */
export async function scanBtAnime(params: ScanBtAnimeParams): Promise<BtScanSummary> {
  const { group, title, bgmId, rules, interactive, onSiteProgress, onCookiesUpdated } = params
  const aliases = effectiveAliases(title, params.aliases)
  const excludeKeywords = [...new Set((params.excludeKeywords ?? []).map(item => item.trim()).filter(Boolean))]
  const ignoredKeys = new Set((params.ignoredTorrentKeys ?? []).map(item => item.trim()).filter(Boolean))
  const keepRelease = (rel: BtSiteRelease): boolean =>
    !matchesExcludeKeywords(rel.title, excludeKeywords) && !isReleaseIgnored(rel, ignoredKeys)
  const filterOutcome = (outcome: BtSiteScanOutcome): BtSiteScanOutcome => {
    if (!outcome.ok || outcome.skipped) return outcome
    return { ...outcome, releases: outcome.releases.filter(keepRelease) }
  }
  const report = (outcome: BtSiteScanOutcome) => {
    const filtered = filterOutcome(outcome)
    onSiteProgress?.(filtered)
    return filtered
  }

  // 并行拉取 HTTP 站点 + 蜜柑全量列表；两个末日站串行跑 WebView 避免并发弹出验证窗口
  const [anibtOut, nyaaOut, dmhyOut, bangumiOut, acgripOut, mikanRaw, acgnxOuts] = await Promise.all([
    scanAnibt(group, bgmId, aliases).then(report),
    scanNyaa(group.id, group.sites.nyaa, title, aliases).then(report),
    scanDmhy(group.id, group.sites.dmhy, title, aliases).then(report),
    scanBangumiMoe(group.id, group.sites.bangumiMoe, title, aliases).then(report),
    scanAcgrip(group, group.sites.acgrip, title, aliases).then(report),
    fetchMikanAll(group.id, group.sites.mikan),
    (async () => {
      const asia = report(await scanAcgnx(group.id, 'acgnxAsia', group.sites.acgnxAsia, title, aliases, interactive, onCookiesUpdated))
      const global = report(await scanAcgnx(group.id, 'acgnxGlobal', group.sites.acgnxGlobal, title, aliases, interactive, onCookiesUpdated))
      return [asia, global] as const
    })()
  ])

  const phase1Outcomes: BtSiteScanOutcome[] = [anibtOut, nyaaOut, dmhyOut, bangumiOut, acgripOut, ...acgnxOuts]
  const matchedHashes = new Set<string>()
  for (const outcome of phase1Outcomes) {
    for (const rel of outcome.releases) {
      if (rel.infoHash) matchedHashes.add(rel.infoHash.toLowerCase())
    }
  }

  // 蜜柑：同时用繁简折叠别名匹配 + 跨站 infoHash 精确关联，兜底任意繁转简/日文汉字转换差异
  const mikanOut: BtSiteScanOutcome = report(
    mikanRaw.ok && !mikanRaw.skipped
      ? {
          ...mikanRaw,
          releases: mikanRaw.releases.filter(rel =>
            (rel.infoHash && matchedHashes.has(rel.infoHash.toLowerCase()))
            || matchesAnimeAliases(rel.title, aliases)
          )
        }
      : mikanRaw
  )

  const outcomes: BtSiteScanOutcome[] = [anibtOut, mikanOut, nyaaOut, dmhyOut, acgnxOuts[0], acgnxOuts[1], bangumiOut, acgripOut]
  const scannedBySite: Partial<Record<BtManageSite, BtSiteRelease[]>> = {}
  const succeededSites = new Set<BtManageSite>()
  const siteErrors: Partial<Record<BtManageSite, string>> = {}

  for (const outcome of outcomes) {
    if (outcome.ok && !outcome.skipped) {
      scannedBySite[outcome.site] = outcome.releases
      succeededSites.add(outcome.site)
    } else if (!outcome.ok && outcome.error) {
      siteErrors[outcome.site] = outcome.error
    }
  }

  const keepTorrent = (item: BtTorrentItem): boolean => {
    if (isTorrentIgnored(item, ignoredKeys)) return false
    if (matchesExcludeKeywords(item.title, excludeKeywords)) return false
    for (const rel of Object.values(item.sites)) {
      if (rel && matchesExcludeKeywords(rel.title, excludeKeywords)) return false
    }
    return true
  }

  const existingTorrents = (params.existingTorrents ?? []).filter(keepTorrent)
  const torrents = mergeScannedTorrents(
    existingTorrents,
    scannedBySite,
    succeededSites,
    aliases,
    rules
  ).filter(keepTorrent)

  return { outcomes, torrents, siteErrors }
}

// ---------- 单站与多站删除 ----------

async function deleteOnAnibt(account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('anibt', account)
  if (err) return { site: 'anibt', ok: false, error: err }
  const res = await deletion(account.apiKey, release.remoteId, false)
  if (!res.ok) return { site: 'anibt', ok: false, error: res.error || 'AniBT 删除失败' }
  if (res.state === 'completed') return { site: 'anibt', ok: true }
  for (let attempt = 0; attempt < 15; attempt++) {
    await delay(2000)
    const status = await deletion(account.apiKey, release.remoteId, true)
    if (status.ok && status.state === 'completed') return { site: 'anibt', ok: true }
    if (status.ok && status.state === 'failed') return { site: 'anibt', ok: false, error: status.error || 'AniBT 删除失败' }
  }
  return { site: 'anibt', ok: false, error: 'AniBT 删除请求已受理，请稍后刷新确认结果' }
}

async function fetchMikanToken(groupId: string, account: SiteAccountConfig): Promise<string> {
  const tokenReply = await Network.manageFetch(groupId, 'mikan', credentials(account), '/Home/AntiforgeryToken')
  if (ok(tokenReply)) {
    try {
      const parsed = JSON.parse(tokenReply.text) as { token?: string }
      if (parsed.token) return parsed.token
    } catch {
      // fall through
    }
  }
  const pageReply = await Network.manageFetch(groupId, 'mikan', credentials(account), '/Home/ManagePublish')
  if (ok(pageReply)) return parseMikanAntiforgeryToken(pageReply.text)
  return ''
}

async function deleteOnMikan(groupId: string, account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('mikan', account)
  if (err) return { site: 'mikan', ok: false, error: err }
  await Network.seed(groupId, 'mikan', account.cookies)
  let token = await fetchMikanToken(groupId, account)
  if (!token) return { site: 'mikan', ok: false, error: '无法获取蜜柑防伪令牌，请确认登录未失效' }
  const target = {
    remoteId: release.remoteId,
    infoHash: release.infoHash || release.remoteId,
    origin: '',
    scope: '',
    token,
    fields: {}
  }
  let reply = await Network.manageDelete(groupId, 'mikan', credentials(account), target)
  if (reply.status === 400) {
    token = await fetchMikanToken(groupId, account)
    if (token) reply = await Network.manageDelete(groupId, 'mikan', credentials(account), { ...target, token })
  }
  if (reply.status === 302 || reply.status === 401 || reply.status === 403) {
    return { site: 'mikan', ok: false, error: '蜜柑登录已失效，请在站点账号中重新登录' }
  }
  if (!ok(reply)) return { site: 'mikan', ok: false, error: `蜜柑删除失败（HTTP ${reply.status}）` }
  try {
    const body = JSON.parse(reply.text) as { success?: boolean; message?: string }
    if (body.success === true) return { site: 'mikan', ok: true }
    return { site: 'mikan', ok: false, error: body.message || '蜜柑返回删除失败' }
  } catch {
    return { site: 'mikan', ok: false, error: '蜜柑返回了非预期的响应格式' }
  }
}

async function deleteOnNyaa(groupId: string, account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('nyaa', account)
  if (err) return { site: 'nyaa', ok: false, error: err }
  await Network.seed(groupId, 'nyaa', account.cookies)
  const editReply = await Network.manageFetch(groupId, 'nyaa', credentials(account), `/view/${release.remoteId}/edit`)
  if (editReply.status === 302 || editReply.status === 401 || editReply.status === 403) {
    return { site: 'nyaa', ok: false, error: 'Nyaa 网页登录已失效或无删除权限，请重新打开网页登录' }
  }
  if (editReply.status === 404) return { site: 'nyaa', ok: true }
  if (!ok(editReply)) return { site: 'nyaa', ok: false, error: `无法打开 Nyaa 编辑页（HTTP ${editReply.status}）` }
  const check = parseNyaaEditHtml(editReply.text)
  if (check.isLoginPage) return { site: 'nyaa', ok: false, error: 'Nyaa 网页登录已失效，请重新打开网页登录' }
  if (!check.canDelete) return { site: 'nyaa', ok: false, error: 'Nyaa 编辑页未找到删除按钮，请确认该种子属于当前账号' }

  const delReply = await Network.manageDelete(groupId, 'nyaa', credentials(account), {
    remoteId: release.remoteId,
    infoHash: release.infoHash,
    origin: '',
    scope: '',
    token: '',
    fields: {}
  })
  if (delReply.status >= 300 && delReply.status < 400) {
    return { site: 'nyaa', ok: true }
  }
  if (ok(delReply) && !parseNyaaEditHtml(delReply.text).isLoginPage) {
    return { site: 'nyaa', ok: true }
  }
  return { site: 'nyaa', ok: false, error: `Nyaa 删除失败（HTTP ${delReply.status}）` }
}

async function deleteOnDmhy(groupId: string, account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('dmhy', account)
  if (err) return { site: 'dmhy', ok: false, error: err }
  return withSavedDmhyAccount(groupId, account, async () => {
    const origins = release.origin
      ? [release.origin, ...DMHY_ORIGINS.filter(item => item !== release.origin)]
      : [...DMHY_ORIGINS]
    let origin = ''
    let fields: Record<string, string> = {}
    let lastError = ''
    for (const candidate of origins) {
      const confirmReply = await Network.manageFetch(groupId, 'dmhy', credentials(account), `${candidate}/topics/del/id/${release.remoteId}`)
      const parsed = parseDmhyDeleteConfirmForm(confirmReply.text)
      if (parsed.isChallenge) {
        lastError = '动漫花园触发了人机验证，请在站点账号中通过“打开网页登录”完成验证'
        continue
      }
      if (parsed.isLoginPage || confirmReply.status === 302) {
        lastError = '动漫花园登录已失效，请在站点账号中重新登录'
        continue
      }
      if (ok(confirmReply) && parsed.ok) {
        origin = candidate
        fields = parsed.fields
        break
      }
      lastError = `无法加载动漫花园删除确认页（HTTP ${confirmReply.status}）`
    }
    if (!origin) return { site: 'dmhy', ok: false, error: lastError || '无法加载动漫花园删除确认页' }

    const delReply = await Network.manageDelete(groupId, 'dmhy', credentials(account), {
      remoteId: release.remoteId,
      infoHash: release.infoHash,
      origin,
      scope: release.scope ?? '',
      token: '',
      fields
    })
    if ((delReply.status >= 200 && delReply.status < 400) && !/登入發佈系統|登录发布系统|沒有權限|没有权限/.test(delReply.text)) {
      return { site: 'dmhy', ok: true }
    }
    return { site: 'dmhy', ok: false, error: `动漫花园删除失败（HTTP ${delReply.status}）` }
  })
}

async function deleteOnBangumiMoe(groupId: string, account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('bangumiMoe', account)
  if (err) return { site: 'bangumiMoe', ok: false, error: err }
  await Network.seed(groupId, 'bangumiMoe', account.cookies)
  const reply = await Network.manageDelete(groupId, 'bangumiMoe', credentials(account), {
    remoteId: release.remoteId,
    infoHash: release.infoHash,
    origin: '',
    scope: release.scope ?? '',
    token: '',
    fields: {}
  })
  if (reply.status === 401 || reply.status === 403) {
    return { site: 'bangumiMoe', ok: false, error: '萌番组登录已失效，请在站点账号中重新登录' }
  }
  if (!ok(reply)) return { site: 'bangumiMoe', ok: false, error: `萌番组删除失败（HTTP ${reply.status}）` }
  try {
    const body = JSON.parse(reply.text) as { success?: boolean; message?: string }
    if (body.success === true) return { site: 'bangumiMoe', ok: true }
    return { site: 'bangumiMoe', ok: false, error: body.message || '萌番组返回删除失败' }
  } catch {
    return { site: 'bangumiMoe', ok: false, error: '萌番组返回了非预期的响应格式' }
  }
}

async function deleteOnAcgnx(
  groupId: string,
  site: 'acgnxAsia' | 'acgnxGlobal',
  account: SiteAccountConfig,
  release: BtSiteRelease,
  onCookiesUpdated?: (site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string) => void
): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError(site, account)
  if (err) return { site, ok: false, error: err }
  await Network.seed(groupId, site, account.cookies)

  const primaryScope = release.scope === 'personal' ? 'personal' : 'team'
  const fallbackScope = primaryScope === 'team' ? 'personal' : 'team'
  const stripped = release.title.replace(/^\[[^\]]+\]\s*/, '').trim()
  const segments = stripped.split(/\s+\/\s+|\s+-\s+/).map(s => s.trim()).filter(Boolean)
  const keyword = pickSearchKeywords(segments[0] ?? stripped, segments.slice(1), 1)[0] || stripped.slice(0, 24).trim()
  const candidatePaths: string[] = []
  const addScopePaths = (scope: 'team' | 'personal') => {
    const suffix = scope === 'team' ? '&type=team' : ''
    if (keyword) candidatePaths.push(`/user.php?o=data${suffix}&keyword=${encodeURIComponent(keyword)}`)
    candidatePaths.push(`/user.php?o=data${suffix}`)
    candidatePaths.push(`/user.php?o=data${suffix}&page=2`)
    candidatePaths.push(`/user.php?o=data${suffix}&page=3`)
  }
  addScopePaths(primaryScope)
  addScopePaths(fallbackScope)

  for (const path of candidatePaths) {
    const res = await Network.acgnxWebDelete(groupId, site, path, release.infoHash, release.remoteId)
    const nextCookies = await cookies(groupId, site).catch(() => account.cookies)
    if (nextCookies.length) onCookiesUpdated?.(site, nextCookies, res.userAgent || account.userAgent)
    if (res.ok) return { site, ok: true }
    if (!res.notFound) return { site, ok: false, error: res.error || '末日动漫删除失败' }
  }
  return { site, ok: false, error: '未在末日动漫发布列表中找到该种子（可能已被删除）' }
}

async function deleteOnAcgrip(groupId: string, account: SiteAccountConfig, release: BtSiteRelease): Promise<BtDeleteSiteOutcome> {
  const err = siteManageDeleteError('acgrip', account)
  if (err) return { site: 'acgrip', ok: false, error: err }
  const auth = {
    ...credentials(account),
    apiToken: normalizeAcgripToken(account.apiToken),
    apiUrl: normalizeAcgripApiBase(account.apiUrl)
  }
  const target = {
    remoteId: release.remoteId,
    infoHash: release.infoHash,
    origin: '',
    scope: release.scope ?? '',
    token: '',
    fields: {}
  }
  // 官方文档说明 429 / 503 请稍后重试：自动退避重试最多 2 次
  const retryDelays = [1000, 2000]
  let reply = await Network.manageDelete(groupId, 'acgrip', auth, target)
  for (const waitMs of retryDelays) {
    if (reply.status !== 429 && reply.status !== 503) break
    await delay(waitMs)
    reply = await Network.manageDelete(groupId, 'acgrip', auth, target)
  }
  if (reply.status === 204 || ok(reply)) return { site: 'acgrip', ok: true }
  const detail = formatAcgripErrorDetail(reply.text)
  const suffix = detail ? `：${detail}` : ''
  if (reply.status === 401) return { site: 'acgrip', ok: false, error: `ACG.RIP API Token 无效，请在站点账号中检查${suffix}` }
  if (reply.status === 403) return { site: 'acgrip', ok: false, error: `无权限删除该 ACG.RIP 帖子${suffix}` }
  if (reply.status === 404) return { site: 'acgrip', ok: false, error: 'ACG.RIP 未找到该帖子（可能已被删除）' }
  if (reply.status === 412) return { site: 'acgrip', ok: false, error: `ACG.RIP 帖子版本冲突，请刷新后重试${suffix}` }
  if (reply.status === 429) return { site: 'acgrip', ok: false, error: `ACG.RIP 请求过于频繁（HTTP 429${suffix}），请稍后重试` }
  if (reply.status === 503) return { site: 'acgrip', ok: false, error: `ACG.RIP 服务端暂时不可用（HTTP 503${suffix}），请稍后重试` }
  return { site: 'acgrip', ok: false, error: `ACG.RIP 删除失败（HTTP ${reply.status}${suffix}）` }
}

export async function deleteBtSiteRelease(
  group: GroupAccount,
  release: BtSiteRelease,
  onCookiesUpdated?: (site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string) => void
): Promise<BtDeleteSiteOutcome> {
  const account = group.sites[release.site]
  try {
    switch (release.site) {
      case 'anibt':
        return await deleteOnAnibt(account, release)
      case 'mikan':
        return await deleteOnMikan(group.id, account, release)
      case 'nyaa':
        return await deleteOnNyaa(group.id, account, release)
      case 'dmhy':
        return await deleteOnDmhy(group.id, account, release)
      case 'bangumiMoe':
        return await deleteOnBangumiMoe(group.id, account, release)
      case 'acgnxAsia':
      case 'acgnxGlobal':
        return await deleteOnAcgnx(group.id, release.site, account, release, onCookiesUpdated)
      case 'acgrip':
        return await deleteOnAcgrip(group.id, account, release)
    }
  } catch (error) {
    return { site: release.site, ok: false, error: String(error) }
  }
}

/** 按站点顺序隔离删除单个种子在所选站点上的发布。 */
export async function deleteBtTorrentSites(
  group: GroupAccount,
  torrent: BtTorrentItem,
  sites: BtManageSite[],
  onCookiesUpdated?: (site: BtManageSite, nextCookies: StoredSiteCookie[], userAgent?: string) => void
): Promise<BtDeleteSiteOutcome[]> {
  const outcomes: BtDeleteSiteOutcome[] = []
  for (const site of BT_MANAGE_SITES) {
    if (!sites.includes(site)) continue
    const release = torrent.sites[site]
    if (!release || release.status !== 'active') continue
    outcomes.push(await deleteBtSiteRelease(group, release, onCookiesUpdated))
  }
  return outcomes
}
