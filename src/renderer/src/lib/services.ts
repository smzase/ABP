import { Desktop, Network, Publisher, Torrents, type Account, type Reply, type Torrent, type Upload } from '../mygo.ts'
import type { ApiResult, BgmAnimeDetails, BgmSearchItem, DeleteResult, GroupAccount, GroupMeResult, LocalPublishPayload, LocalPublishResult, MikanSearchItem, MikanSearchKind, PublishPayload, PublishResult, PublishSite, SiteAccountConfig, SiteCaptchaResult, SiteCheckResult, SiteLoginResult, SitePublishResult, StoredSiteCookie, TorrentMeta, WhoamiResult } from '@shared/types.ts'
import { parseTorrent, normalizeTorrentTrackers } from '@shared/bencode.ts'
import { parseFileName } from '@shared/parse-name.ts'
import { parsePublishResponse } from '@shared/publish-response.ts'
import { publishSitesSerially } from '@shared/local-publish.ts'
import { evaluateDmhyLoginResponse, normalizeAcgripToken, SITE_URLS, siteConfigurationError, unavailableCredentialCheck } from '@shared/sites.ts'
import { loadDmhyPublishContext } from '@shared/dmhy-context.ts'
import { extractDmhyTopicLink } from '@shared/dmhy.ts'
import { formatDescription } from '@shared/description-format.ts'
import { mikanEpisodeUrl, parseMikanSearchItems } from '@shared/mikan.ts'

const pool = new Map<string, TorrentMeta>()
export const emptyAccount: Account = { username: '', password: '', userAgent: '', cookies: [] }
export const ok = (reply: Reply) => reply.status >= 200 && reply.status < 300
export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function credentials(value: SiteAccountConfig): Account {
  return { username: value.username, password: value.password, cookies: value.cookies, userAgent: value.userAgent,
    uid: value.uid, apiKey: value.apiKey, apiToken: value.apiToken, apiUrl: value.apiUrl, anonymous: value.anonymous,
    publishAsTeam: value.publishAsTeam, subtitleGroupId: value.subtitleGroupId ?? undefined, publishGroupId: value.publishGroupId ?? undefined }
}

export async function cookies(group: string, site: PublishSite): Promise<StoredSiteCookie[]> {
  return (await Network.cookies(group, site)).map(item => ({ ...item, sameSite: item.sameSite === 'lax' || item.sameSite === 'strict' || item.sameSite === 'no_restriction' ? item.sameSite : 'unspecified' }))
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768))
  return btoa(binary)
}

const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))

export async function addTorrentBytes(fileName: string, bytes: Uint8Array): Promise<TorrentMeta> {
  const upload = normalizeTorrentTrackers(bytes)
  const info = parseTorrent(upload)
  const hash = await crypto.subtle.digest('SHA-1', info.infoRaw.slice())
  const infoHashHex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const token = await Torrents.add({ name: fileName, bytes: encode(upload) })
  const meta = { token, fileName, innerName: info.innerName, totalSize: info.totalSize, trackers: info.trackers,
    hasNyaaTracker: info.hasNyaaTracker, infoHashHex, parsed: parseFileName(info.innerName || fileName) }
  pool.set(token, meta)
  return meta
}

export async function parseFiles(files: Torrent[]): Promise<TorrentMeta[]> {
  const list: TorrentMeta[] = []
  for (const file of files) {
    try { list.push(await addTorrentBytes(file.name, decode(file.bytes))) }
    catch (error) { console.error('种子解析失败', error) }
  }
  return list
}

export async function removeTorrent(token: string) {
  pool.delete(token)
  await Torrents.remove(token)
}

function message(reply: Reply): string {
  const { text, status } = reply
  try {
    const body = JSON.parse(text)
    const error = body.error ?? body
    const details = error.details ?? error.issues ?? error.fields ?? []
    const detail = [details].flat().map(item => {
      if (typeof item !== 'object' || !item) return String(item)
      const field = Array.isArray(item.path) ? item.path.join('.') : item.path ?? item.field ?? item.name
      return [field, item.message ?? item.msg ?? item.error].filter(Boolean).join(': ') || JSON.stringify(item)
    }).join('；')
    return [status, error.code, typeof error === 'string' ? error : error.message ?? error.value ?? text, detail].filter(Boolean).join(' ').slice(0, 600)
  } catch { return `HTTP ${status} ${text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500)}` }
}

async function query<Result>(action: string, value = '', key = '', limit = 10, transform: (body: any) => Result = body => body.data): Promise<ApiResult<Result>> {
  try {
    const reply = await Network.query(action, value, key, limit)
    if (!ok(reply)) return { ok: false, error: message(reply) }
    const body = JSON.parse(reply.text)
    if (body?.ok === false) return { ok: false, error: message(reply) }
    return { ok: true, data: transform(body) }
  } catch (error) { return { ok: false, error: String(error) } }
}

export const anibtWhoami = (key: string) => query<WhoamiResult>('whoami', '', key, 0, body => body.result)
export const anibtGroupMe = (key: string) => query<GroupMeResult>('group', '', key)
export const anibtBgmSearch = (value: string, limit = 10) => query<BgmSearchItem[]>('search', value, '', limit, body => body.data ?? [])
export const searchMikan = (kind: MikanSearchKind, value: string): Promise<ApiResult<MikanSearchItem[]>> => value.trim()
  ? query(kind, value.trim(), '', 0, body => parseMikanSearchItems(kind, body)) : Promise.resolve({ ok: true, data: [] })
export const zhconvertTraditional = (value: string) => query<string>('convert', value, '', 0, body => {
  if (body.code !== 0 || !body.data?.text) throw new Error(body.msg || '繁化姬转换失败')
  return body.data.text
})

export function anibtBgmDetails(bgmId: number) {
  return query<BgmAnimeDetails>('details', String(bgmId), '', 0, body => {
    const name = body.name ?? '', nameCn = body.name_cn ?? ''
    const values = body.infobox?.find((item: { key: string }) => ['别名', '別名'].includes(item.key))?.value
    const latin: string[] = [values].flat().map(item => (typeof item === 'string' ? item : item?.v ?? '').trim())
      .filter(alias => alias !== name && alias !== nameCn && /[A-Za-z]/.test(alias))
    const roman = /\b(no|wa|ga|ni|de|to|mo|yo|tsu|shi|chi|kun|san|chan|sama)\b/i
    const english = /[:'’]|\b(the|of|and|for|beyond|journey|season|story|world)\b/i
    let romaji = latin.find(alias => roman.test(alias)) ?? ''
    let en = latin.find(alias => english.test(alias) && alias !== romaji) ?? ''
    if (!romaji && latin.length === 1 && !english.test(latin[0])) romaji = latin[0]
    if (!en && latin.length > 1) en = latin.find(alias => alias !== romaji) ?? ''
    if (!romaji && latin.length > 1) romaji = latin.find(alias => alias !== en) ?? ''
    return { bgmId, name, nameCn, romaji, en }
  })
}

export async function deletion(key: string, id: string, check: boolean): Promise<DeleteResult> {
  try {
    const reply = await Network.query(check ? 'deletion' : 'delete', id, key, 0)
    if (check && ok(reply)) return { ok: true, state: JSON.parse(reply.text).result?.state ?? 'pending' }
    if (!check && [200, 202].includes(reply.status)) return { ok: true, state: reply.status === 200 ? 'completed' : 'pending' }
    return { ok: false, error: message(reply) }
  } catch (error) { return { ok: false, error: String(error) } }
}

export async function anibtPublish(payload: PublishPayload): Promise<PublishResult> {
  try {
    const { apiKey, notes, ...values } = payload
    const reply = await Publisher.publish('anibt', { ...emptyAccount, apiKey }, {
      ...values, description: notes, groupId: '', teamId: '', address: '', mikanBangumiId: null, nyaaInformation: '', nyaaHidden: false, nyaaRemake: false
    })
    if (!ok(reply)) return { ok: false, error: { message: message(reply), httpStatus: reply.status } }
    return parsePublishResponse(JSON.parse(reply.text), reply.status)
  } catch (error) { return { ok: false, error: { message: String(error) } } }
}

const session = (group: string, site: PublishSite, action: string, account: SiteAccountConfig, value = '') =>
  Network.sessionRequest(group, site, action, credentials(account), value)

const dmhyRequests = new Map<string, Promise<void>>()
const dmhyCaptchas = new Set<string>()

async function withDmhySession<Result>(group: string, action: () => Promise<Result>): Promise<Result> {
  const previous = dmhyRequests.get(group) ?? Promise.resolve()
  const current = previous.then(action)
  const settled = current.then(() => undefined, () => undefined)
  dmhyRequests.set(group, settled)
  try {
    return await current
  } finally {
    if (dmhyRequests.get(group) === settled) dmhyRequests.delete(group)
  }
}

function withSavedDmhyAccount<Result>(group: string, account: SiteAccountConfig, action: () => Promise<Result>) {
  return withDmhySession(group, async () => {
    const loginCookies = dmhyCaptchas.has(group) ? await cookies(group, 'dmhy') : null
    try {
      await Network.seed(group, 'dmhy', account.cookies)
      return await action()
    } finally {
      if (loginCookies) {
        await Network.seed(group, 'dmhy', loginCookies).catch(() => {
          dmhyCaptchas.delete(group)
          console.warn('动漫花园登录会话恢复失败，请刷新验证码')
        })
      }
    }
  })
}

export function clearSiteCookies(group: string, site: PublishSite) {
  if (site !== 'dmhy') return Network.seed(group, site, [])
  return withDmhySession(group, async () => {
    await Network.seed(group, site, [])
    dmhyCaptchas.delete(group)
  })
}

function dmhyContext(group: string, account: SiteAccountConfig) {
  return loadDmhyPublishContext(async url => {
    const reply = await session(group, 'dmhy', 'page', account, url)
    return { url: reply.url, ok: ok(reply), status: reply.status, text: async () => reply.text }
  }, account.identityName)
}

async function teams(group: string, account: SiteAccountConfig): Promise<{ _id: string; name: string }[]> {
  const reply = await session(group, 'bangumiMoe', 'check', account)
  const list = ok(reply) && JSON.parse(reply.text)
  if (!Array.isArray(list) || !list.length) throw new Error('未检测到可发布的萌番组团队，请确认账号已登录并加入团队')
  return list
}

export async function checkSite(site: PublishSite, account: SiteAccountConfig, group: string): Promise<SiteCheckResult> {
  const missing = siteConfigurationError(site, account)
  if (missing) return { ok: false, message: missing }
  try {
    if (site === 'anibt') {
      const result = await anibtGroupMe(account.apiKey)
      if (!result.ok || !result.data) return { ok: false, message: result.error || '检查失败' }
      return { ok: true, message: '检查通过', identityName: result.data.name, slug: result.data.slug, scopes: result.data.scopes }
    }
    if (site === 'nyaa') {
      const reply = await session(group, site, 'check', account)
      const valid = [400, 422].includes(reply.status) && /torrent|file|missing/i.test(reply.text) && !/invalid (?:username|password|credentials)|unauthorized/i.test(reply.text)
      return { ok: valid, message: valid ? '账号认证通过' : message(reply) }
    }
    if (site !== 'dmhy' && site !== 'bangumiMoe') return unavailableCredentialCheck(site)
    if (site === 'dmhy') {
      const result = await withSavedDmhyAccount(group, account, () => dmhyContext(group, account))
      return { ok: result.ok, message: result.ok ? `检查通过：${result.identityName}` : result.error }
    }
    await Network.seed(group, site, account.cookies)
    await teams(group, account)
    return { ok: true, message: '检查通过' }
  } catch (error) { return { ok: false, message: String(error) } }
}

export async function captcha(group: string, account: SiteAccountConfig): Promise<SiteCaptchaResult> {
  try {
    return await withDmhySession(group, async () => {
      dmhyCaptchas.delete(group)
      await Network.seed(group, 'dmhy', account.cookies)
      const reply = await session(group, 'dmhy', 'captcha', { ...account, userAgent: account.userAgent || await Desktop.agent() })
      if (!ok(reply) || !reply.text.startsWith('data:image/')) return { ok: false, message: message(reply) }
      dmhyCaptchas.add(group)
      return { ok: true, dataUrl: reply.text }
    })
  } catch (error) { return { ok: false, message: String(error) } }
}

export function loginSite(group: string, site: PublishSite, account: SiteAccountConfig, code = '', manual = false): Promise<SiteLoginResult> {
  const login = () => performLogin(group, site, account, code, manual)
  return site === 'dmhy' ? withDmhySession(group, login) : login()
}

async function performLogin(group: string, site: PublishSite, account: SiteAccountConfig, code: string, manual: boolean): Promise<SiteLoginResult> {
  let userAgent = account.userAgent || await Desktop.agent()
  let result = { ok: true, message: '登录成功' }
  try {
    if (site !== 'dmhy' && site !== 'bangumiMoe') throw new Error('该站点不支持网页登录')
    if (site === 'dmhy' && manual) dmhyCaptchas.delete(group)
    if (manual || site !== 'dmhy') await Network.seed(group, site, account.cookies)
    if (manual) {
      userAgent = await Network.manualLogin(group, site) || userAgent
      if (site === 'dmhy' && (await session(group, site, 'check', { ...account, userAgent })).status !== 200) throw new Error('未检测到动漫花园登录状态')
    } else {
      if (!account.username.trim() || !account.password) throw new Error('请先填写账号和密码')
      if (site === 'dmhy' && (!code.trim() || !dmhyCaptchas.delete(group))) {
        return { ok: false, message: '请先获取并填写验证码', cookies: account.cookies, userAgent }
      }
      const reply = await session(group, site, 'login', { ...account, userAgent }, code)
      if (site === 'dmhy') result = evaluateDmhyLoginResponse(reply.text)
      else if (!ok(reply) || JSON.parse(reply.text).success !== true) throw new Error(message(reply))
      if (!ok(reply)) result.ok = false
    }
    if (site === 'bangumiMoe') await teams(group, { ...account, userAgent })
  } catch (error) { result = { ok: false, message: String(error) } }
  return { ...result, userAgent, cookies: await cookies(group, site).catch(() => account.cookies) }
}

async function topicLink(raw: string, data: Upload, account: SiteAccountConfig) {
  const origin = new URL(data.address).origin
  let link = extractDmhyTopicLink(raw, data.title, origin)
  for (let attempt = 0; !link && attempt < 5; attempt++) {
    if (attempt) await delay(1000)
    for (const path of ['/topics/mlist/scope/team', `/topics/list?keyword=${encodeURIComponent(data.title)}`]) {
      const reply = await session(data.groupId, 'dmhy', 'page', account, origin + path).catch(() => null)
      if (reply) link = extractDmhyTopicLink(reply.text, data.title, origin)
      if (link) break
    }
  }
  return link
}

async function publishOne(site: PublishSite, account: SiteAccountConfig, payload: LocalPublishPayload, meta: TorrentMeta): Promise<SitePublishResult> {
  const data: Upload = { ...payload, torrentToken: meta.token, teamId: '', address: '', animeIdType: 'bgm', animeId: String(payload.bgmId),
    description: formatDescription(site, payload.descriptionMd), preview: false, nyaa: false }
  if (site === 'anibt' && !payload.bgmId) throw new Error('启用 AniBT 时必须填写 bgmId')
  if (site === 'nyaa' && !meta.hasNyaaTracker) throw new Error('Nyaa 发布要求种子包含 http://nyaa.tracker.wf:7777/announce')
  if (site === 'dmhy') {
    const context = await dmhyContext(data.groupId, account)
    if (!context.ok) throw new Error(context.error)
    data.address = context.url
    data.teamId = context.teamId
  }
  if (site === 'bangumiMoe') {
    await Network.seed(data.groupId, site, account.cookies)
    const list = await teams(data.groupId, account)
    const team = account.identityName ? list.find(item => item.name === account.identityName) : list[0]
    if (!team?._id) throw new Error('未找到萌番组团队，请检查 Cookie 和团队名称')
    data.teamId = team._id
  }
  const auth = credentials(account)
  if (site === 'acgrip') auth.apiToken = normalizeAcgripToken(account.apiToken)
  const reply = await Publisher.publish(site, auth, data)
  const success = (url?: string) => ({ site, ok: true, url })
  const failure = (error = message(reply)) => ({ site, ok: false, httpStatus: reply.status, error })
  if (site === 'mikan') return ok(reply) ? success(mikanEpisodeUrl(meta.infoHashHex)) : failure()
  if (site === 'dmhy') return ok(reply) && /上傳成功|種子已存在/.test(reply.text) ? success(await topicLink(reply.text, data, account)) : failure()
  let body
  try { body = JSON.parse(reply.text) } catch { return site === 'nyaa' && ok(reply) ? success('https://nyaa.si/upload') : failure() }
  if (site === 'anibt') {
    if (!ok(reply)) return failure()
    const result = parsePublishResponse(body, reply.status)
    return result.ok ? success(result.previewUrl || (result.releaseId ? `https://anibt.net/release/${result.releaseId}` : undefined)) : failure(result.error?.message)
  }
  if (site === 'nyaa' && ok(reply)) {
    const id = body.id ?? body.torrent_id ?? body.torrent?.id
    return success(body.url || (id != null ? `https://nyaa.si/view/${id}` : 'https://nyaa.si/upload'))
  }
  if (site === 'acgnxAsia' || site === 'acgnxGlobal') {
    if ([200, 302].includes(Number(body.code)) && body.infohash) return success(`${SITE_URLS[site]}/show-${body.infohash}.html`)
  }
  if (site === 'bangumiMoe') {
    const id = body.success ? body.torrent?._id : body.message?.match(/torrent same as\s+(.+)/i)?.[1]
    if (id) return success(`https://bangumi.moe/torrent/${id}`)
  }
  if (site === 'acgrip' && ok(reply) && body.id != null) return success(`https://acg.rip/t/${body.id}`)
  return failure()
}

export async function localPublish(payload: LocalPublishPayload, groups: GroupAccount[]): Promise<LocalPublishResult> {
  const group = groups.find(item => item.id === payload.groupId)
  if (!group) return { ok: false, sites: [], error: '发布组不存在' }
  const live = pool.get(payload.torrentToken ?? '')
  let meta = live
  try {
    if (!meta) meta = await addTorrentBytes(payload.torrentFileName, decode(await Torrents.restore(payload.recordId)))
    if (live) await Torrents.archive(live.token, payload.recordId)
    const sites = await publishSitesSerially(payload.sites, site => {
      const account = group.sites[site]
      const publish = () => publishOne(site, account, payload, meta!)
      return site === 'dmhy' ? withSavedDmhyAccount(group.id, account, publish) : publish()
    })
    return { ok: sites.length > 0 && sites.every(item => item.ok), sites }
  } catch (error) { return { ok: false, sites: [], error: String(error) } }
  finally { if (meta && !live) await removeTorrent(meta.token) }
}
