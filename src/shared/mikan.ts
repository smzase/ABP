import type { MikanSearchItem, MikanSearchKind } from './types.ts'

export interface MikanPublishInput {
  title: string
  torrentBase64: string
  descriptionBbcode: string
  bangumiId: number | null
  subtitleGroupId: number | null
  publishGroupId: number | null
}

/** Mikan episode IDs are the torrent's SHA-1 info hash, not the publishing group ID. */
export function mikanEpisodeUrl(infoHashHex: string): string {
  if (!/^[\da-f]{40}$/i.test(infoHashHex)) throw new Error('Invalid torrent info hash')
  return `https://mikanani.me/Home/Episode/${infoHashHex.toLowerCase()}`
}

function positiveId(value: unknown): number | undefined {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function subjectId(value: unknown): number | undefined {
  return positiveId(text(value).match(/^https?:\/\/(?:www\.)?(?:bgm\.tv|bangumi\.tv|chii\.in)\/subject\/(\d+)(?:[/?#]|$)/i)?.[1])
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseMikanSearchItems(kind: MikanSearchKind, value: unknown): MikanSearchItem[] {
  if (!Array.isArray(value)) return []
  const idKey = kind === 'bangumi' ? 'BangumiId' : kind === 'subtitleGroup' ? 'SubtitleGroupId' : 'PublishGroupId'
  return value.flatMap((row) => {
    if (!isRow(row)) return []
    const id = positiveId(row[idKey])
    const name = text(row.Name) || text(row.ChsName) || text(row.JpnName)
    if (!id || !name) return []
    return [{ id, name, secondaryName: text(row.JpnName) || undefined, bgmId: subjectId(row.BangumiUrl) }]
  })
}

function normalizedTitle(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

export function parseMikanBangumi(value: unknown): MikanSearchItem | null {
  if (!isRow(value) || 'bangumiId' in value || 'subtitleGroupId' in value) return null
  const id = positiveId(value.id)
  const original = text(value.titleOriginal) || text(value.romanTitle)
  const name = text(value.title) || original
  if (!id || !name) return null
  return { id, name, secondaryName: original || undefined, bgmId: subjectId(value.bangumiUrl) }
}

export function parseMikanPage(kind: 'season' | 'bangumi' | 'subtitleGroup', value: unknown, keyword: string) {
  if (!isRow(value) || !Array.isArray(value.items)) throw new Error('蜜柑列表响应格式无效')
  const items = new Map<number, MikanSearchItem>()
  const filter = normalizedTitle(keyword)
  for (const row of value.items) {
    if (!isRow(row)) continue
    if (kind === 'season') {
      const series = parseMikanBangumi(row)
      if (series) items.set(series.id, series)
      continue
    }
    const id = positiveId(kind === 'bangumi' ? row.bangumiId : row.subtitleGroupId)
    const name = text(kind === 'bangumi' ? row.bangumiTitle : row.subtitleGroupName)
    if (!id || !name || items.has(id)) continue
    if (kind === 'subtitleGroup' && (!filter || !normalizedTitle(name).includes(filter))) continue
    items.set(id, { id, name })
  }
  return { items: [...items.values()], hasMore: kind !== 'season' && value.hasMore === true && value.items.length > 0 }
}

export function mergeMikanItems(...lists: MikanSearchItem[][]): MikanSearchItem[] {
  const merged = new Map<number, MikanSearchItem>()
  for (const list of lists) {
    for (const item of list) {
      const previous = merged.get(item.id)
      if (!previous || (!previous.bgmId && item.bgmId)) merged.set(item.id, item)
    }
  }
  return [...merged.values()]
}

/**
 * 自动填 Mikan ID 时优先核对搜索结果里的 bgm.tv subject id；
 * 老响应没有 BangumiUrl 时，才退回到完整标题精确匹配，绝不盲取第一条模糊结果。
 */
export function selectMikanBangumiMatch(
  items: MikanSearchItem[],
  bgmId: number,
  names: string[]
): MikanSearchItem | null {
  const bySubject = items.find((item) => item.bgmId === bgmId)
  if (bySubject) return bySubject
  const expected = new Set(names.map(normalizedTitle).filter(Boolean))
  return items.find((item) => item.bgmId == null &&
    [item.name, item.secondaryName ?? ''].some((name) => expected.has(normalizedTitle(name)))
  ) ?? null
}

/** 蜜柑文档中的 trackers 明确不进入 ABP 的 payload。 */
export function buildMikanRequestBody(input: MikanPublishInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: input.title,
    torrentBase64: input.torrentBase64,
    description: input.descriptionBbcode
  }
  // Mikan only applies these two when both are present.
  if (input.bangumiId && input.subtitleGroupId) {
    body.bangumiId = input.bangumiId
    body.subtitleGroupId = input.subtitleGroupId
  }
  if (input.publishGroupId) body.publishGroupId = input.publishGroupId
  return body
}
