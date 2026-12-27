import {
  BT_MANAGE_SITES,
  type BtManageSite,
  type BtSiteRelease,
  type BtTorrentItem,
  type SubtitleDetectRule
} from './types.ts'
import { foldToSimplified } from './ts-fold.ts'
import { parseFileName } from './parse-name.ts'
import { DEFAULT_SUBTITLE_RULES } from './subtitle-detect.ts'

/**
 * BT发布管理纯逻辑：各站点列表/表单解析、繁简归一化别名匹配（适配蜜柑繁转简）、
 * 跨站 infoHash/标题归并、增量刷新合并与集数分组排序。
 *
 * 注意：本目录由 Node 直接以 type-stripping 方式执行，仅使用可擦除 TS 语法。
 */

const SITE_TITLE_PRIORITY: readonly BtManageSite[] = [
  'anibt',
  'dmhy',
  'nyaa',
  'bangumiMoe',
  'acgnxAsia',
  'acgnxGlobal',
  'acgrip',
  'mikan'
]

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"'
  }
  return value.replace(/&(?:#x([\da-f]+)|#(\d+)|([a-z][\da-z]+));/gi, (entity, hex: string, dec: string, name: string) => {
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity
    }
    if (dec) {
      const code = Number(dec)
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity
    }
    return named[name.toLowerCase()] ?? entity
  })
}

function stripTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function extractInfoHash(value: string): string {
  const magnet = value.match(/xt=urn:btih:([\da-f]{40})/i)?.[1]
  if (magnet) return magnet.toLowerCase()
  const direct = value.match(/\b([\da-f]{40})\b/i)?.[1]
  return direct ? direct.toLowerCase() : ''
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = bytes
  let idx = 0
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024
    idx++
  }
  return `${size >= 100 || idx === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[idx]}`
}

/** 繁简折叠 + NFKC + 小写 + 标点归为空格，用于标题匹配。 */
export function normalizeBtMatchText(value: string): string {
  return foldToSimplified(value)
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/\.(torrent|mkv|mp4|avi|webm)$/i, '')
    .replace(/[^\p{Letter}\p{Number}\u3040-\u30ff\u3400-\u9fff]+/gu, ' ')
    .trim()
}

/** 繁简折叠后的紧凑标题键：保留简/繁标签、集数、编码、版本差异，消除空格/标点/繁简字形差异。 */
export function compactBtTitleKey(value: string): string {
  return normalizeBtMatchText(value).replace(/\s+/g, '')
}

function containsAlias(haystack: string, compactHaystack: string, normalizedAlias: string): boolean {
  const aliasCompact = normalizedAlias.replace(/\s+/g, '')
  if (!aliasCompact || /^\d+$/.test(aliasCompact)) return false
  if (/^[a-z0-9 ]+$/i.test(normalizedAlias)) {
    if (aliasCompact.length < 3) return false
    const tokenPattern = new RegExp(`(?:^| )${escapeRegExp(normalizedAlias)}(?:$| )`, 'i')
    if (tokenPattern.test(haystack)) return true
  } else if (aliasCompact.length >= 2 && haystack.includes(normalizedAlias)) {
    return true
  }
  return aliasCompact.length >= 4 && compactHaystack.includes(aliasCompact)
}

/** 判断一条种子标题是否命中番剧别名列表（支持繁体/日文汉字与蜜柑繁转简双向兼容）。 */
export function matchesAnimeAliases(title: string, aliases: string[]): boolean {
  const haystack = normalizeBtMatchText(title)
  if (!haystack) return false
  const compactHaystack = haystack.replace(/\s+/g, '')
  for (const rawAlias of aliases) {
    const normalized = normalizeBtMatchText(rawAlias)
    if (!normalized) continue
    if (containsAlias(haystack, compactHaystack, normalized)) return true
  }
  return false
}

/**
 * 判断种子标题是否命中任一排除关键词（忽略大小写与简繁差异）：
 * - 含标点/括号的关键词（如 `[sins]`、`01-12`）在繁简折叠后的原文上做精确子串匹配，避免误伤；
 * - 纯 ASCII 字母数字词（如 `sins`、`720p`、`raw`）按词边界匹配；
 * - 含中日文字符的词（如 `合集`、`繁日双语`）支持子串与归一化双向匹配。
 */
export function matchesExcludeKeywords(title: string, excludeKeywords: string[]): boolean {
  if (!title || excludeKeywords.length === 0) return false
  const rawFolded = foldToSimplified(title).normalize('NFKC').toLocaleLowerCase()
  const normalizedTitle = normalizeBtMatchText(title)
  for (const rawKeyword of excludeKeywords) {
    const kw = foldToSimplified(rawKeyword).normalize('NFKC').toLocaleLowerCase().trim()
    if (!kw) continue
    if (/[^\p{Letter}\p{Number}\u3040-\u30ff\u3400-\u9fff\s]/u.test(kw)) {
      if (rawFolded.includes(kw)) return true
      continue
    }
    if (/^[a-z0-9 ]+$/i.test(kw)) {
      const normalizedKw = kw.replace(/\s+/g, ' ').trim()
      if (!normalizedKw) continue
      const tokenPattern = new RegExp(`(?:^| )${escapeRegExp(normalizedKw)}(?:$| )`, 'i')
      if (tokenPattern.test(normalizedTitle)) return true
      continue
    }
    if (rawFolded.includes(kw)) return true
    const normalizedKw = normalizeBtMatchText(kw)
    if (normalizedKw && normalizedTitle.includes(normalizedKw)) return true
  }
  return false
}

/** 提取一条种子的所有稳定忽略标识（key / hash / site:remoteId），确保刷新时不再重新纳入。 */
export function collectTorrentIgnoreTokens(torrent: BtTorrentItem): string[] {
  const tokens = new Set<string>()
  if (torrent.key.trim()) tokens.add(torrent.key.trim())
  const hash = torrent.infoHash.trim().toLowerCase()
  if (/^[\da-f]{40}$/.test(hash)) tokens.add(`hash:${hash}`)
  const compact = compactBtTitleKey(torrent.title)
  if (compact) tokens.add(`title:${compact}`)
  for (const rel of Object.values(torrent.sites)) {
    if (!rel) continue
    const relHash = rel.infoHash.trim().toLowerCase()
    if (/^[\da-f]{40}$/.test(relHash)) tokens.add(`hash:${relHash}`)
    if (rel.remoteId.trim()) tokens.add(`site:${rel.site}:${rel.remoteId.trim()}`)
  }
  return [...tokens]
}

export function isReleaseIgnored(release: BtSiteRelease, ignoredKeys: ReadonlySet<string>): boolean {
  if (ignoredKeys.size === 0) return false
  const hash = release.infoHash.trim().toLowerCase()
  if (hash && ignoredKeys.has(`hash:${hash}`)) return true
  const remoteId = release.remoteId.trim()
  if (remoteId && ignoredKeys.has(`site:${release.site}:${remoteId}`)) return true
  const compact = compactBtTitleKey(release.title)
  if (compact && ignoredKeys.has(`title:${compact}`)) return true
  return false
}

export function isTorrentIgnored(torrent: BtTorrentItem, ignoredKeys: ReadonlySet<string>): boolean {
  if (ignoredKeys.size === 0) return false
  if (ignoredKeys.has(torrent.key)) return true
  const hash = torrent.infoHash.trim().toLowerCase()
  if (hash && ignoredKeys.has(`hash:${hash}`)) return true
  const compact = compactBtTitleKey(torrent.title)
  if (compact && ignoredKeys.has(`title:${compact}`)) return true
  for (const rel of Object.values(torrent.sites)) {
    if (rel && isReleaseIgnored(rel, ignoredKeys)) return true
  }
  return false
}

function isCjkChar(value: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(value)
}

function cjkCount(value: string): number {
  return (value.match(/[\u3040-\u30ff\u3400-\u9fff]/g) ?? []).length
}

function expandSearchCandidates(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const out: string[] = []
  const push = (value: string) => {
    const clean = value.trim()
    if (!clean) return
    const compact = compactBtTitleKey(clean)
    if (compact.length < 2 || /^\d+$/.test(compact)) return
    if (!out.includes(clean)) out.push(clean)
  }

  // 1) 提取主标题核心前缀（避免 Bangumi 带副标题的长全名或 ·/‧ 异体点号导致服务端 LIKE 检索漏结果）
  const colonPrefix = trimmed.split(/\s*(?:[:：～~—―]| - )\s*/)[0]?.trim() ?? ''
  if (colonPrefix && colonPrefix !== trimmed) {
    const okCjk = isCjkChar(colonPrefix) && cjkCount(colonPrefix) >= 4
    const okLatin = !isCjkChar(colonPrefix) && compactBtTitleKey(colonPrefix).length >= 6
    if (okCjk || okLatin) push(colonPrefix)
  }
  if (isCjkChar(trimmed)) {
    // 如 "凶乱令嬢ニア・リストン 病弱令嬢に転生した..." -> "凶乱令嬢ニア・リストン"
    const spacePrefix = trimmed.split(/[\s\u3000]+/)[0]?.trim() ?? ''
    if (spacePrefix && spacePrefix !== trimmed && cjkCount(spacePrefix) >= 4) {
      push(spacePrefix)
    }
    // 长中文名含异体间隔号（· / ‧ / ・）或逗号时，取前半核心段避免标点差异导致精确子串不命中；
    // 日文片假名姓名中的中黑点（・）保持完整，仅在超长句逗号处切分
    const hasKana = /[\u3040-\u30ff]/.test(trimmed)
    if (!hasKana && trimmed.length > 10) {
      const dotPrefix = trimmed.split(/[·‧・•，,、]/)[0]?.trim() ?? ''
      if (dotPrefix && dotPrefix !== trimmed && cjkCount(dotPrefix) >= 4) {
        push(dotPrefix)
      }
    } else if (hasKana && trimmed.length > 14) {
      const commaPrefix = trimmed.split(/[、，,]/)[0]?.trim() ?? ''
      if (commaPrefix && commaPrefix !== trimmed && cjkCount(commaPrefix) >= 4) {
        push(commaPrefix)
      }
    }
  }
  push(trimmed)
  return out
}

/**
 * 为服务端搜索接口挑选最多 max 个高命中率关键词：
 * - 不做繁简折叠去重（动漫花园 / 末日动漫等服务端检索不自动繁简互通，需分别保留）
 * - 优先提取日文/罗马音短主标题（单次查询即可同时命中简繁双版本），再补简体与繁体中文核心词
 */
export function pickSearchKeywords(title: string, aliases: string[], max = 4): string[] {
  const rawList = [title, ...aliases].map(item => item.trim()).filter(Boolean)
  const seenExact = new Set<string>()
  const unique: string[] = []
  for (const raw of rawList) {
    for (const candidate of expandSearchCandidates(raw)) {
      const exactKey = candidate.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
      if (!exactKey || seenExact.has(exactKey)) continue
      seenExact.add(exactKey)
      unique.push(candidate)
    }
  }

  const hasKana = (s: string) => /[\u3040-\u30ff]/.test(s)
  const hasHan = (s: string) => /[\u3400-\u9fff]/.test(s)
  const hasLatinOnly = (s: string) => !isCjkChar(s) && /[A-Za-z]/.test(s)
  const preferCoreLength = (list: string[], minScoreLen: number) => [...list].sort((a, b) => {
    const aLen = compactBtTitleKey(a).length
    const bLen = compactBtTitleKey(b).length
    const aGood = aLen >= minScoreLen ? 0 : 1
    const bGood = bLen >= minScoreLen ? 0 : 1
    if (aGood !== bGood) return aGood - bGood
    return aLen - bLen
  })

  const japanese = preferCoreLength(unique.filter(hasKana), 4)
  const latin = preferCoreLength(unique.filter(hasLatinOnly), 6)
  const chinese = unique.filter(item => hasHan(item) && !hasKana(item))
  const chineseSimplified = preferCoreLength(chinese.filter(item => foldToSimplified(item) === item), 4)
  const chineseTraditional = preferCoreLength(chinese.filter(item => foldToSimplified(item) !== item), 4)

  const chosen: string[] = []
  const add = (value: string | undefined) => {
    if (!value || chosen.includes(value) || chosen.length >= max) return
    chosen.push(value)
  }

  add(japanese[0])
  add(latin[0])
  add(chineseSimplified[0])
  add(chineseTraditional[0])
  for (const item of preferCoreLength(unique, 4)) add(item)
  return chosen.slice(0, max)
}

export function extractEpisodeKey(
  title: string,
  aliases: string[],
  rules: SubtitleDetectRule[] = DEFAULT_SUBTITLE_RULES
): string {
  const expandedAliases = [...new Set(aliases.flatMap(alias => {
    const trimmed = alias.trim()
    if (!trimmed) return []
    const folded = foldToSimplified(trimmed)
    return folded !== trimmed ? [trimmed, folded] : [trimmed]
  }))]
  const parsed = parseFileName(title, rules, expandedAliases)
  return parsed.episode ?? ''
}

function parseTimestamp(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d{10}$/.test(trimmed)) return Number(trimmed) * 1000
  if (/^\d{13}$/.test(trimmed)) return Number(trimmed)
  // 常见站点格式: 2026/12/19 12:25 或 2026/12/19
  const slash = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[\sT](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (slash) {
    const [, y, m, d, hh = '0', mm = '0', ss = '0'] = slash
    const ts = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime()
    return Number.isFinite(ts) ? ts : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

// ---------- 各站点解析器 ----------

function readXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${escapeRegExp(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegExp(tag)}>`, 'i')
  const match = block.match(re)?.[1]
  if (!match) return ''
  const cdata = match.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/)?.[1]
  return decodeHtmlEntities((cdata ?? match).trim())
}

/** 解析 AniBT `/rss/anime.xml` 或 `/rss/group/{slug}.xml`。 */
export function parseAnibtRssXml(xml: string): BtSiteRelease[] {
  const results: BtSiteRelease[] = []
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1]
    const releaseId = readXmlTag(block, 'anibt:releaseId') || readXmlTag(block, 'guid')
    const title = readXmlTag(block, 'anibt:releaseTitle') || readXmlTag(block, 'title')
    if (!releaseId || !title) continue
    const infoHash = extractInfoHash(readXmlTag(block, 'infohash') || block)
    const link = readXmlTag(block, 'anibt:releasePageUrl') || readXmlTag(block, 'link') || `https://anibt.net/release/${releaseId}`
    const sizeNum = Number(readXmlTag(block, 'anibt:fileSize') || readXmlTag(block, 'contentLength'))
    const pubDate = readXmlTag(block, 'pubDate')
    results.push({
      site: 'anibt',
      remoteId: releaseId,
      infoHash,
      title,
      url: link,
      sizeText: formatBytes(sizeNum),
      publishedAt: parseTimestamp(pubDate),
      status: 'active'
    })
  }
  return results
}

/** 解析 AniBT `/api/anime/groups?bgmId=...` 中指定字幕组的资源列表。 */
export function parseAnibtGroupsResponse(body: unknown, groupSlug: string, groupName = ''): BtSiteRelease[] {
  if (!body || typeof body !== 'object') return []
  const data = (body as { data?: { groups?: unknown[] } }).data
  if (!Array.isArray(data?.groups)) return []
  const slugLower = groupSlug.trim().toLowerCase()
  const nameKey = compactBtTitleKey(groupName)
  const matched = data.groups.find((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== 'object') return false
    const row = entry as Record<string, unknown>
    if (slugLower && typeof row.slug === 'string' && row.slug.toLowerCase() === slugLower) return true
    if (!slugLower && nameKey && typeof row.name === 'string' && compactBtTitleKey(row.name) === nameKey) return true
    return false
  })
  if (!matched || !Array.isArray(matched.items)) return []
  const results: BtSiteRelease[] = []
  for (const raw of matched.items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const releaseId = typeof item.releaseId === 'string' ? item.releaseId : ''
    const title = typeof item.title === 'string' ? item.title : ''
    if (!releaseId || !title) continue
    const magnet = typeof item.magnet === 'string' ? item.magnet : ''
    const size = typeof item.size === 'number' ? item.size : null
    const publishedAt = typeof item.publishedAt === 'number' ? item.publishedAt : null
    results.push({
      site: 'anibt',
      remoteId: releaseId,
      infoHash: extractInfoHash(magnet),
      title,
      url: `https://anibt.net/release/${releaseId}`,
      sizeText: formatBytes(size),
      publishedAt,
      status: 'active'
    })
  }
  return results
}

/** 提取蜜柑页面上的 ASP.NET Core `__RequestVerificationToken`。 */
export function parseMikanAntiforgeryToken(html: string): string {
  const input = html.match(/<input\b[^>]*name=["']__RequestVerificationToken["'][^>]*>/i)?.[0]
  if (!input) return ''
  return decodeHtmlEntities(input.match(/\bvalue=["']([^"']+)["']/i)?.[1] ?? '').trim()
}

/** 解析蜜柑 `/Home/ManagePublish` 页面（同时兼容新版 Yuzu 主题与旧版经典列表）。 */
export function parseMikanManageHtml(html: string): {
  loggedIn: boolean
  token: string
  releases: BtSiteRelease[]
  nextPage: number | null
} {
  const token = parseMikanAntiforgeryToken(html)
  const hasLogout = /\/Account\/Logout|\/Account\/Manage/i.test(html)
  const hasManageTable = /id=["']?yz-manage-rows["']?|DeletePublishedEpisode|EditEpisode/i.test(html)
  const hasLoginForm = /action=["']\/Account\/Login["']/i.test(html) && !hasLogout && !hasManageTable
  const loggedIn = (hasLogout || hasManageTable) && !hasLoginForm

  const releases: BtSiteRelease[] = []
  const seen = new Set<string>()
  const pushRow = (hash: string, title: string, sizeText: string, timeText: string) => {
    const cleanHash = hash.toLowerCase()
    const cleanTitle = title.trim()
    if (!/^[\da-f]{40}$/.test(cleanHash) || !cleanTitle || seen.has(cleanHash)) return
    seen.add(cleanHash)
    releases.push({
      site: 'mikan',
      remoteId: cleanHash,
      infoHash: cleanHash,
      title: cleanTitle,
      url: `https://mikanani.me/Home/Episode/${cleanHash}`,
      sizeText: sizeText.trim(),
      publishedAt: parseTimestamp(timeText),
      status: 'active'
    })
  }

  const parseRowsFrom = (source: string) => {
    for (const rowMatch of source.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
      const rowAttrs = rowMatch[1]
      const rowBody = rowMatch[2]
      const hash = (rowAttrs.match(/\bdata-hash=["']?([\da-f]{40})["']?/i)?.[1]
        || rowBody.match(/\/Home\/(?:Episode|DeletePublishedEpisode|EditEpisode)\/([\da-f]{40})/i)?.[1]
        || rowBody.match(/\/Download\/\d+\/([\da-f]{40})\.torrent/i)?.[1]
        || rowBody.match(/xt=urn:btih:([\da-f]{40})/i)?.[1]
        || '').toLowerCase()
      if (!hash) continue
      const titleMatch = rowBody.match(/<a\b[^>]*class=["'][^"']*(?:yz-table__name|magnet-link-wrap)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)
        || rowBody.match(/<a\b[^>]*href=["'][^"']*\/Home\/Episode\/[\da-f]{40}[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)
      let title = titleMatch ? stripTags(titleMatch[1]) : ''
      if (!title) {
        const dataName = rowBody.match(/\bdata-name=["']([^"']+)["']/i)?.[1]
        if (dataName) title = decodeHtmlEntities(dataName).trim()
      }
      if (!title) continue
      let sizeText = stripTags(rowBody.match(/<td\b[^>]*class=["'][^"']*yz-table__size[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? '')
      let timeText = stripTags(rowBody.match(/<td\b[^>]*class=["'][^"']*yz-table__time[^"']*["'][^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? '')
      if (!sizeText || !timeText) {
        for (const cell of rowBody.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)) {
          const text = stripTags(cell[1])
          if (!sizeText && /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|KiB|MiB|GiB)$/i.test(text)) sizeText = text
          else if (!timeText && /^\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(text)) timeText = text
        }
      }
      pushRow(hash, title, sizeText, timeText)
    }
  }

  const tbodyMatch = html.match(/<tbody\b[^>]*id=["']?yz-manage-rows["']?[^>]*>([\s\S]*?)<\/tbody>/i)
  if (tbodyMatch) parseRowsFrom(tbodyMatch[1])
  if (releases.length === 0) parseRowsFrom(html)
  if (releases.length === 0) {
    // 兜底：若蜜柑页面未使用表格结构，直接提取 /Home/Episode/<hash> 链接
    for (const anchor of html.matchAll(/<a\b[^>]*href=["'][^"']*\/Home\/Episode\/([\da-f]{40})[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const text = stripTags(anchor[2])
      if (text && !/^(?:编辑|編輯|删除|刪除|下载|下載|查看)$/.test(text)) pushRow(anchor[1], text, '', '')
    }
  }

  const nextMatch = html.match(/href=["'][^"']*\/Home\/ManagePublish\?[^"']*\bpage=(\d+)[^"']*["'][^>]*>\s*(?:下一页|下一頁|Next|»|›)/i)
  const nextPage = nextMatch ? Number(nextMatch[1]) : null
  return { loggedIn, token, releases, nextPage: nextPage && nextPage > 1 ? nextPage : null }
}

/** 解析 Nyaa `/user/<username>` 列表页。 */
export function parseNyaaUserHtml(html: string, origin = 'https://nyaa.si'): {
  releases: BtSiteRelease[]
  hasNextPage: boolean
} {
  const releases: BtSiteRelease[] = []
  const tbody = html.match(/<table\b[^>]*class=["'][^"']*torrent-list[^"']*["'][^>]*>[\s\S]*?<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? ''
  for (const rowMatch of tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1]
    const cells = [...row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)]
    if (cells.length < 5) continue
    // Cell 2 含 view/<id>（忽略 comments 链接 #comments）
    const titleCell = cells[1][2]
    let remoteId = ''
    let title = ''
    for (const anchor of titleCell.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = anchor[1].match(/\bhref=["']([^"']+)["']/i)?.[1] ?? ''
      const viewId = href.match(/^\/view\/(\d+)$/)?.[1]
      if (!viewId) continue
      remoteId = viewId
      title = decodeHtmlEntities(anchor[1].match(/\btitle=["']([^"']+)["']/i)?.[1] ?? '') || stripTags(anchor[2])
    }
    if (!remoteId || !title) continue
    const linkCell = cells[2][2]
    const infoHash = extractInfoHash(linkCell)
    const sizeText = stripTags(cells[3][2])
    const tsAttr = cells[4][1].match(/\bdata-timestamp=["'](\d+)["']/i)?.[1] ?? ''
    const publishedAt = tsAttr ? parseTimestamp(tsAttr) : parseTimestamp(stripTags(cells[4][2]))
    releases.push({
      site: 'nyaa',
      remoteId,
      infoHash,
      title,
      url: `${origin}/view/${remoteId}`,
      sizeText,
      publishedAt,
      status: 'active'
    })
  }
  const hasNextPage = /<li\b[^>]*class=["'][^"']*\bnext\b(?![^"']*\bdisabled\b)[^"']*["']/i.test(html)
    || /<a\b[^>]*rel=["']next["']/i.test(html)
  return { releases, hasNextPage }
}

/** 检查 Nyaa `/view/<id>/edit` 是否已登录且可删除。 */
export function parseNyaaEditHtml(html: string): { canDelete: boolean; isLoginPage: boolean } {
  const isLoginPage = /<input\b[^>]*name=["']username["']/i.test(html) && /<input\b[^>]*name=["']password["']/i.test(html)
  const canDelete = !isLoginPage && /<input\b[^>]*name=["']delete["'][^>]*value=["']Delete["']/i.test(html)
  return { canDelete, isLoginPage }
}

export function isBotChallengeHtml(html: string): boolean {
  return /cf-chl-|challenge-platform|ALTCHA Sentinel|<title>\s*(?:Just a moment|请稍候|請稍候)/i.test(html)
}

/** 解析动漫花园 `/topics/mlist` 或 `/topics/mlist/scope/team` 页面。 */
export function parseDmhyMlistHtml(
  html: string,
  origin: string,
  scope: 'team' | 'personal'
): {
  releases: BtSiteRelease[]
  hasNextPage: boolean
  isLoginPage: boolean
  isChallenge: boolean
} {
  if (isBotChallengeHtml(html)) {
    return { releases: [], hasNextPage: false, isLoginPage: false, isChallenge: true }
  }
  if (/登入發佈系統|登录发布系统|action=["'][^"']*\/user\/login/i.test(html)) {
    return { releases: [], hasNextPage: false, isLoginPage: true, isChallenge: false }
  }
  const releases: BtSiteRelease[] = []
  const tbody = html.match(/<table\b[^>]*id=["']topic_list["'][^>]*>[\s\S]*?<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? ''
  for (const rowMatch of tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1]
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    if (cells.length < 3) continue
    const dateText = stripTags(cells[0][1])
    const titleCell = cells[2][1]
    const viewMatch = titleCell.match(/<a\b[^>]*href=["'](\/topics\/view\/(\d+)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i)
    const delId = row.match(/\/topics\/del\/id\/(\d+)/i)?.[1]
    const remoteId = delId || viewMatch?.[2] || ''
    const title = viewMatch ? stripTags(viewMatch[3]) : ''
    if (!remoteId || !title) continue
    const viewHref = viewMatch?.[1] ? new URL(viewMatch[1], origin).toString() : `${origin}/topics/view/${remoteId}.html`
    releases.push({
      site: 'dmhy',
      remoteId,
      infoHash: '',
      title,
      url: viewHref,
      sizeText: '',
      publishedAt: parseTimestamp(dateText),
      scope,
      origin,
      status: 'active'
    })
  }
  const hasNextPage = /<a\b[^>]*href=["'][^"']*\/page\/\d+[^"']*["'][^>]*>\s*(?:下一頁|下一页|Next)/i.test(html)
  return { releases, hasNextPage, isLoginPage: false, isChallenge: false }
}

/** 解析动漫花园 `/topics/del/id/<id>` 二次确认页面的隐藏表单字段。 */
export function parseDmhyDeleteConfirmForm(html: string): {
  ok: boolean
  fields: Record<string, string>
  isLoginPage: boolean
  isChallenge: boolean
} {
  if (isBotChallengeHtml(html)) {
    return { ok: false, fields: {}, isLoginPage: false, isChallenge: true }
  }
  if (/登入發佈系統|登录发布系统|action=["'][^"']*\/user\/login/i.test(html)) {
    return { ok: false, fields: {}, isLoginPage: true, isChallenge: false }
  }
  const form = html.match(/<form\b[^>]*id=["']uploadForm["'][^>]*>([\s\S]*?)<\/form>/i)?.[1]
  if (!form) {
    return { ok: false, fields: {}, isLoginPage: false, isChallenge: false }
  }
  const fields: Record<string, string> = {}
  for (const input of form.matchAll(/<input\b([^>]*)>/gi)) {
    const attrs = input[1]
    const type = (attrs.match(/\btype=["']([^"']+)["']/i)?.[1] ?? '').toLowerCase()
    if (type !== 'hidden') continue
    const name = decodeHtmlEntities(attrs.match(/\bname=["']([^"']+)["']/i)?.[1] ?? '').trim()
    const value = decodeHtmlEntities(attrs.match(/\bvalue=["']([^"']*)["']/i)?.[1] ?? '')
    if (name) fields[name] = value
  }
  return { ok: Object.keys(fields).length > 0, fields, isLoginPage: false, isChallenge: false }
}

/** 解析萌番组 `/api/torrent/my`、`/api/torrent/team` 或 `/api/v2/torrent/search` JSON 响应。 */
export function parseBangumiMoeTorrents(
  body: unknown,
  scope: 'team' | 'personal',
  filter?: { teamId?: string; uploaderId?: string }
): {
  releases: BtSiteRelease[]
  pageCount: number
  totalCount: number | null
  rawCount: number
  rawIds: string[]
} {
  if (!body || typeof body !== 'object') return { releases: [], pageCount: 1, totalCount: null, rawCount: 0, rawIds: [] }
  const doc = body as { page_count?: unknown; count?: unknown; torrents?: unknown }
  const torrents = Array.isArray(doc.torrents) ? doc.torrents : []
  const totalCount = typeof doc.count === 'number' && Number.isFinite(doc.count) && doc.count >= 0
    ? Math.floor(doc.count)
    : null
  const pageCount = typeof doc.page_count === 'number' && doc.page_count > 0
    ? Math.floor(doc.page_count)
    : (totalCount !== null && totalCount > 0 && torrents.length > 0
      ? Math.max(1, Math.ceil(totalCount / Math.max(torrents.length, 10)))
      : 1)
  if (!torrents.length) return { releases: [], pageCount, totalCount, rawCount: 0, rawIds: [] }
  const releases: BtSiteRelease[] = []
  const rawIds: string[] = []
  for (const raw of torrents) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = typeof item._id === 'string' ? item._id : ''
    if (id) rawIds.push(id)
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!id || !title) continue
    if (filter?.teamId && item.team_id !== filter.teamId) continue
    if (filter?.uploaderId && item.uploader_id !== filter.uploaderId) continue
    const infoHash = extractInfoHash(
      (typeof item.infoHash === 'string' ? item.infoHash : '')
      || (typeof item.magnet === 'string' ? item.magnet : '')
    )
    const sizeText = typeof item.size === 'string' ? item.size.trim() : ''
    const pub = typeof item.publish_time === 'string' ? parseTimestamp(item.publish_time) : null
    releases.push({
      site: 'bangumiMoe',
      remoteId: id,
      infoHash,
      title,
      url: `https://bangumi.moe/torrent/${id}`,
      sizeText,
      publishedAt: pub,
      scope,
      status: 'active'
    })
  }
  return { releases, pageCount, totalCount, rawCount: torrents.length, rawIds }
}

/** 解析末日动漫 (`share.acgnx.se` / `www.acgnx.se`) `user.php?o=data` 页面 HTML。 */
export function parseAcgnxDataHtml(
  html: string,
  site: 'acgnxAsia' | 'acgnxGlobal',
  origin: string,
  scope: 'team' | 'personal'
): {
  releases: BtSiteRelease[]
  hasNextPage: boolean
  isLoginPage: boolean
  isChallenge: boolean
} {
  if (isBotChallengeHtml(html)) {
    return { releases: [], hasNextPage: false, isLoginPage: false, isChallenge: true }
  }
  if (/user\.php\?o=login/i.test(html) && !/user\.php\?o=login&(?:amp;)?act=logout/i.test(html) && !/table\b[^>]*class=["'][^"']*list_style/i.test(html)) {
    return { releases: [], hasNextPage: false, isLoginPage: true, isChallenge: false }
  }
  const releases: BtSiteRelease[] = []
  const tbody = html.match(/<table\b[^>]*class=["'][^"']*list_style[^"']*["'][^>]*>[\s\S]*?<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? ''
  for (const rowMatch of tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1]
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    if (cells.length < 5) continue
    const dateText = stripTags(cells[0][1])
    const showMatch = row.match(/<a\b[^>]*href=["'][^"']*show-([\da-f]{40})\.html["'][^>]*>([\s\S]*?)<\/a>/i)
    const editId = row.match(/act=edit&(?:amp;)?id=(\d+)/i)?.[1] ?? ''
    const infoHash = showMatch?.[1]?.toLowerCase() ?? ''
    const title = showMatch ? stripTags(showMatch[2]) : ''
    if ((!infoHash && !editId) || !title) continue
    const sizeText = stripTags(cells[3][1])
    releases.push({
      site,
      remoteId: editId || infoHash,
      infoHash,
      title,
      url: infoHash ? `${origin}/show-${infoHash}.html` : `${origin}/user.php?o=data&act=edit&id=${editId}`,
      sizeText,
      publishedAt: parseTimestamp(dateText),
      scope,
      origin,
      status: 'active'
    })
  }
  const hasNextPage = /<a\b[^>]*href=["'][^"']*page=\d+[^"']*["'][^>]*>\s*(?:下一頁|下一页|Next|»)/i.test(html)
  return { releases, hasNextPage, isLoginPage: false, isChallenge: false }
}

export interface AcgripTeamInfo {
  id: number
  name: string
  role: string
}

export interface AcgripMeInfo {
  id: number
  displayName: string
  teams: AcgripTeamInfo[]
}

/** 解析 ACG.RIP 新版发布 API `GET /me` 响应。 */
export function parseAcgripMeResponse(body: unknown): AcgripMeInfo | null {
  if (!body || typeof body !== 'object') return null
  const data = (body as { data?: unknown }).data
  if (!data || typeof data !== 'object') return null
  const doc = data as Record<string, unknown>
  const id = typeof doc.id === 'number' && Number.isInteger(doc.id) && doc.id > 0 ? doc.id : 0
  if (!id) return null
  const displayName = typeof doc.display_name === 'string' ? doc.display_name.trim() : ''
  const teams: AcgripTeamInfo[] = []
  if (Array.isArray(doc.teams)) {
    for (const raw of doc.teams) {
      if (!raw || typeof raw !== 'object') continue
      const row = raw as Record<string, unknown>
      const tid = typeof row.id === 'number' && Number.isInteger(row.id) && row.id > 0 ? row.id : 0
      const name = typeof row.name === 'string' ? row.name.trim() : ''
      if (!tid || !name) continue
      teams.push({ id: tid, name, role: typeof row.role === 'string' ? row.role.trim() : '' })
    }
  }
  return { id, displayName, teams }
}

/** 从 ACG.RIP `GET /me` 返回的发布组列表中按配置挑选目标团队；指定名称不匹配时报错而不静默替换。 */
export function selectAcgripTeam(
  teams: AcgripTeamInfo[],
  identityName: string,
  preferredTeamId: number | null = null,
  fallbackGroupName = ''
): { ok: true; team: AcgripTeamInfo } | { ok: false; error: string } {
  if (teams.length === 0) {
    return { ok: false, error: '当前 ACG.RIP 账号未加入任何发布组，无法以团队身份发布' }
  }
  const wanted = identityName.trim()
  if (wanted) {
    const exact = teams.find(item => item.name === wanted)
      ?? teams.find(item => item.name.toLowerCase() === wanted.toLowerCase())
    if (exact) return { ok: true, team: exact }
    const available = teams.map(item => item.name).join('、')
    return { ok: false, error: `未在 ACG.RIP 发布组中找到“${wanted}”（可选：${available}）` }
  }
  if (preferredTeamId && preferredTeamId > 0) {
    const byId = teams.find(item => item.id === preferredTeamId)
    if (byId) return { ok: true, team: byId }
  }
  if (teams.length === 1) return { ok: true, team: teams[0] }
  const groupName = fallbackGroupName.trim()
  if (groupName) {
    const byGroup = teams.find(item => item.name === groupName)
      ?? teams.find(item => item.name.toLowerCase() === groupName.toLowerCase())
    if (byGroup) return { ok: true, team: byGroup }
  }
  const available = teams.map(item => item.name).join('、')
  return { ok: false, error: `当前 ACG.RIP 账号加入了多个发布组（${available}），请在站点账号中填写要使用的团队名` }
}

/** 解析 ACG.RIP 公开 JSON 列表 `GET /api/public/posts` 响应。 */
export function parseAcgripPublicPostsResponse(body: unknown, scope: 'team' | 'personal'): BtSiteRelease[] {
  if (!body || typeof body !== 'object') return []
  const data = (body as { data?: unknown }).data
  if (!data || typeof data !== 'object') return []
  const items = (data as { items?: unknown }).items
  if (!Array.isArray(items)) return []
  const releases: BtSiteRelease[] = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = typeof item.id === 'number' && Number.isInteger(item.id) && item.id > 0 ? String(item.id) : ''
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!id || !title) continue
    const infoHash = extractInfoHash(typeof item.info_hash === 'string' ? item.info_hash : '')
    const sizeBytes = typeof item.content_size_bytes === 'number' ? item.content_size_bytes : null
    const publishedAt = typeof item.created_at === 'string' ? parseTimestamp(item.created_at) : null
    releases.push({
      site: 'acgrip',
      remoteId: id,
      infoHash,
      title,
      url: `https://acg.rip/t/${id}`,
      sizeText: formatBytes(sizeBytes),
      publishedAt,
      scope,
      status: 'active'
    })
  }
  return releases
}

/** 从 ACG.RIP 响应体中提取可读错误摘要（支持 JSON error.code/message 与 nginx HTML 错误页）。 */
export function formatAcgripErrorDetail(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { code?: unknown; message?: unknown }
      message?: unknown
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim().slice(0, 160)
    }
    if (parsed.error && typeof parsed.error === 'object') {
      const code = typeof parsed.error.code === 'string' ? parsed.error.code.trim() : ''
      const msg = typeof parsed.error.message === 'string' ? parsed.error.message.trim() : ''
      if (code && msg && msg !== code) return `${code}: ${msg}`.slice(0, 160)
      if (code) return code.slice(0, 160)
      if (msg) return msg.slice(0, 160)
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim().slice(0, 160)
    }
  } catch {
    // non-JSON response (e.g. nginx 503 HTML page)
  }
  const titleMatch = trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch) {
    const title = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
    if (title) return title.slice(0, 160)
  }
  return stripTags(trimmed).slice(0, 160)
}

// ---------- 跨站聚合、蜜柑繁转简联动与刷新合并 ----------

function chooseDisplayTitle(sitesMap: Partial<Record<BtManageSite, BtSiteRelease>>, fallback = ''): string {
  for (const site of SITE_TITLE_PRIORITY) {
    const entry = sitesMap[site]
    if (entry?.title) return entry.title
  }
  return fallback
}

function chooseSizeText(sitesMap: Partial<Record<BtManageSite, BtSiteRelease>>, fallback = ''): string {
  for (const site of SITE_TITLE_PRIORITY) {
    const entry = sitesMap[site]
    if (entry?.sizeText) return entry.sizeText
  }
  return fallback
}

function choosePublishedAt(sitesMap: Partial<Record<BtManageSite, BtSiteRelease>>, fallback: number | null = null): number | null {
  let latest: number | null = fallback
  for (const site of BT_MANAGE_SITES) {
    const ts = sitesMap[site]?.publishedAt
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      if (latest === null || ts > latest) latest = ts
    }
  }
  return latest
}

/**
 * 将多站点扫描结果与已有记录归并成统一的 BtTorrentItem 列表：
 * 1) 相同 infoHash 的多站点记录自动归并（即使蜜柑把繁体/日文汉字改写为简体）
 * 2) 无 infoHash 的站点（如动漫花园列表）通过繁简折叠后的紧凑标题与已有条目精确归并
 * 3) 刷新时，仅对本次扫描成功的站点更新/标记删除；扫描失败的站点保留旧缓存不误清
 */
export function mergeScannedTorrents(
  existingTorrents: BtTorrentItem[],
  scannedBySite: Partial<Record<BtManageSite, BtSiteRelease[]>>,
  succeededSites: ReadonlySet<BtManageSite>,
  aliases: string[],
  rules: SubtitleDetectRule[] = DEFAULT_SUBTITLE_RULES
): BtTorrentItem[] {
  const itemsByKey = new Map<string, BtTorrentItem>()
  const hashToKey = new Map<string, string>()
  const foldedTitleToKey = new Map<string, string>()

  const registerKey = (item: BtTorrentItem) => {
    itemsByKey.set(item.key, item)
    if (item.infoHash) hashToKey.set(item.infoHash, item.key)
    const titles = new Set<string>([item.title])
    for (const rel of Object.values(item.sites)) {
      if (rel?.title) titles.add(rel.title)
    }
    for (const title of titles) {
      const compact = compactBtTitleKey(title)
      if (compact) foldedTitleToKey.set(compact, item.key)
    }
  }

  // 先装载已有条目：成功扫描的站点先暂标待比对，失败站点原样保留
  for (const prev of existingTorrents) {
    const nextSites: Partial<Record<BtManageSite, BtSiteRelease>> = {}
    for (const site of BT_MANAGE_SITES) {
      const rel = prev.sites[site]
      if (!rel) continue
      if (succeededSites.has(site)) {
        // 如果本次扫描没再出现，则保留为 deleted 状态
        nextSites[site] = {
          ...rel,
          status: 'deleted',
          deletedAt: rel.deletedAt ?? Date.now(),
          lastError: undefined
        }
      } else {
        nextSites[site] = { ...rel }
      }
    }
    const copy: BtTorrentItem = {
      ...prev,
      sites: nextSites
    }
    registerKey(copy)
  }

  // 把带 infoHash 的站点先合入，确保无 infoHash 的站点（DMHY）能挂到对应 hash 条目上
  const allScanned: BtSiteRelease[] = []
  for (const site of BT_MANAGE_SITES) {
    const list = scannedBySite[site]
    if (!list) continue
    for (const rel of list) allScanned.push(rel)
  }
  allScanned.sort((a, b) => Number(Boolean(b.infoHash)) - Number(Boolean(a.infoHash)))

  for (const rel of allScanned) {
    const hash = rel.infoHash.toLowerCase()
    const compact = compactBtTitleKey(rel.title)
    let targetKey = (hash && hashToKey.get(hash)) || (compact && foldedTitleToKey.get(compact)) || ''

    // 如果以前仅有 title:<...> 条目，现在扫到了带 infoHash 的条目，升级它的 key 并保留已有站点
    if (targetKey && hash && !targetKey.startsWith('hash:')) {
      const old = itemsByKey.get(targetKey)
      if (old) {
        const upgradedKey = `hash:${hash}`
        itemsByKey.delete(targetKey)
        old.key = upgradedKey
        old.infoHash = hash
        targetKey = upgradedKey
        registerKey(old)
      }
    }

    if (!targetKey) {
      targetKey = hash ? `hash:${hash}` : `title:${compact || `${rel.site}:${rel.remoteId}`}`
      const created: BtTorrentItem = {
        key: targetKey,
        title: rel.title,
        infoHash: hash,
        episodeKey: extractEpisodeKey(rel.title, aliases, rules),
        sizeText: rel.sizeText,
        publishedAt: rel.publishedAt,
        sites: {}
      }
      registerKey(created)
    }

    const bucket = itemsByKey.get(targetKey)!
    bucket.sites[rel.site] = {
      ...rel,
      infoHash: hash || bucket.infoHash,
      status: 'active',
      deletedAt: null,
      lastError: undefined
    }
    if (!bucket.infoHash && hash) bucket.infoHash = hash
    bucket.title = chooseDisplayTitle(bucket.sites, bucket.title)
    bucket.sizeText = chooseSizeText(bucket.sites, bucket.sizeText)
    bucket.publishedAt = choosePublishedAt(bucket.sites, bucket.publishedAt)
    bucket.episodeKey = extractEpisodeKey(bucket.title, aliases, rules)
    registerKey(bucket)
  }

  return [...itemsByKey.values()].sort((a, b) => {
    const epDiff = compareEpisodeKeys(a.episodeKey, b.episodeKey)
    if (epDiff !== 0) return epDiff
    const timeDiff = (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
    if (timeDiff !== 0) return timeDiff
    return a.title.localeCompare(b.title)
  })
}

function episodeSortRank(key: string): { kind: number; num: number; raw: string } {
  const trimmed = key.trim()
  if (!trimmed) return { kind: 3, num: -1, raw: '' }
  const range = trimmed.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/)
  if (range) return { kind: 1, num: Number(range[2]), raw: trimmed }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return { kind: 0, num: Number(trimmed), raw: trimmed }
  return { kind: 2, num: 0, raw: trimmed }
}

/** 集数排序：普通单集按集号倒序（最新集在前），随后是合集范围，再随后是 OVA/SP，最后是未识别集数。 */
export function compareEpisodeKeys(a: string, b: string): number {
  const ra = episodeSortRank(a)
  const rb = episodeSortRank(b)
  if (ra.kind !== rb.kind) return ra.kind - rb.kind
  if (ra.num !== rb.num) return rb.num - ra.num
  return ra.raw.localeCompare(rb.raw)
}

export interface BtEpisodeGroup {
  episodeKey: string
  torrents: BtTorrentItem[]
}

export function groupTorrentsByEpisode(torrents: BtTorrentItem[]): BtEpisodeGroup[] {
  const map = new Map<string, BtTorrentItem[]>()
  for (const item of torrents) {
    const key = item.episodeKey || ''
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  return [...map.entries()]
    .sort(([a], [b]) => compareEpisodeKeys(a, b))
    .map(([episodeKey, list]) => ({ episodeKey, torrents: list }))
}
