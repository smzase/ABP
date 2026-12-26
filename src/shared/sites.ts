import {
  BT_MANAGE_SITES,
  PUBLISH_SITES,
  type BtManageSite,
  type GroupAccount,
  type PublishSite,
  type SiteAccountConfig,
  type SiteAccounts,
  type SiteCheckResult
} from './types.ts'

export const SITE_LABELS: Record<PublishSite, string> = {
  anibt: 'AniBT',
  mikan: '蜜柑计划',
  nyaa: 'Nyaa',
  dmhy: '动漫花园',
  acgnxAsia: '末日动漫',
  acgnxGlobal: 'AcgnX',
  bangumiMoe: '萌番组',
  acgrip: 'ACG.RIP'
}

/** 设置页与连通性检测共用的站点入口，避免 UI 展示地址和实际检测地址各写一份。 */
export const SITE_URLS: Record<PublishSite, string> = {
  anibt: 'https://anibt.net',
  mikan: 'https://mikanani.me',
  nyaa: 'https://nyaa.si',
  dmhy: 'https://share.dmhy.org',
  acgnxAsia: 'https://share.acgnx.se',
  acgnxGlobal: 'https://www.acgnx.se',
  bangumiMoe: 'https://bangumi.moe',
  acgrip: 'https://acg.rip'
}

export const SITE_DESCRIPTION_FORMAT: Record<PublishSite, 'markdown' | 'html' | 'bbcode'> = {
  anibt: 'markdown',
  mikan: 'bbcode',
  nyaa: 'markdown',
  dmhy: 'html',
  acgnxAsia: 'html',
  acgnxGlobal: 'html',
  bangumiMoe: 'html',
  // ACG.RIP Publish API v1 accepts raw Markdown via content_format: "markdown".
  acgrip: 'markdown'
}

export const ACGRIP_API_BASE = 'https://acg.rip/api/ncp/publish/v1'
export const ACGRIP_SANDBOX_API_BASE = 'https://acg.rip/api/ncp/sandbox/v1'

/** 规范化 ACG.RIP Token：兼容旧版 tpx://acg.rip/... 链接与误粘贴的 Bearer 前缀。 */
export function normalizeAcgripToken(value: string): string {
  return value
    .trim()
    .replace(/^Bearer\s+/i, '')
    .replace(/^tpx:\/\/(?:www\.)?acg\.rip\/+/i, '')
    .trim()
}

/** 规范化 ACG.RIP 新版发布 API 基地址；旧版 /api/post 或空值自动映射到生产基地址。 */
export function normalizeAcgripApiBase(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ACGRIP_API_BASE
  if (/^https:\/\/(?:www\.)?acg\.rip\/api\/post$/i.test(trimmed)) return ACGRIP_API_BASE
  const stripped = trimmed.replace(/\/(?:posts|me|categories)$/i, '')
  if (/^https:\/\/(?:www\.)?acg\.rip\/api\/ncp\/publish\/v1$/i.test(stripped)) return ACGRIP_API_BASE
  if (/^https:\/\/(?:www\.)?acg\.rip\/api\/ncp\/sandbox\/v1$/i.test(stripped)) return ACGRIP_SANDBOX_API_BASE
  return stripped
}

export function isValidAcgripApiBase(value: string): boolean {
  const normalized = normalizeAcgripApiBase(value)
  return normalized === ACGRIP_API_BASE || normalized === ACGRIP_SANDBOX_API_BASE
}

function cleanResponseMessage(raw: string, fallback: string): string {
  const text = raw.trim()
  if (!text) return fallback
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    for (const key of ['error', 'message', 'value', 'detail']) {
      if (typeof value[key] === 'string' && value[key]) return value[key]
    }
  } catch {
    // Fall back to a compact text response below.
  }
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || fallback
}

export function evaluateDmhyLoginResponse(raw: string): { ok: boolean; message: string } {
  if (/登入成功|登录成功/.test(raw)) return { ok: true, message: '登录成功' }
  if (/帳戶密碼錯誤|帐户密码错误|账户密码错误/.test(raw)) return { ok: false, message: '账号或密码错误' }
  if (/驗證碼錯誤|验证码错误/.test(raw)) return { ok: false, message: '验证码错误，请重新输入' }
  return { ok: false, message: cleanResponseMessage(raw, '登录失败，站点未返回可识别的结果') }
}

/** 这些站点只提供有发布副作用的上传端点，不能用空发布请求冒充凭据验证。 */
export function unavailableCredentialCheck(
  site: 'mikan' | 'acgnxAsia' | 'acgnxGlobal'
): SiteCheckResult {
  if (site === 'mikan') {
    return { ok: true, verified: false, message: 'API Token 已填写；蜜柑未提供独立验证接口，将在实际发布时验证' }
  }
  return {
    ok: true,
    verified: false,
    message: 'UID 与 API Token 已填写；官方 API 仅提供上传端点，将在实际发布时验证'
  }
}

export function defaultSiteAccount(site: PublishSite): SiteAccountConfig {
  return {
    // In local mode every site starts disabled; AniBT mode forces this row on
    // in the account editor without changing the user's local-mode preference.
    enabled: false,
    apiKey: '',
    apiUrl: site === 'acgrip' ? ACGRIP_API_BASE : '',
    apiToken: '',
    uid: '',
    username: '',
    password: '',
    cookies: [],
    userAgent: '',
    identityName: '',
    anonymous: false,
    publishAsTeam: false,
    subtitleGroupId: null,
    subtitleGroupName: '',
    publishGroupId: null,
    publishGroupName: '',
    slug: '',
    scopes: [],
    status: '',
    lastCheckedAt: null
  }
}

/** ACG.RIP 的 Rails 表单勾选“以联盟身份发布”时只发送值 1；未勾选则不发送该字段。 */
export function acgripPostAsTeamValue(account: SiteAccountConfig): '1' | null {
  return account.publishAsTeam ? '1' : null
}

export function defaultSiteAccounts(): SiteAccounts {
  return Object.fromEntries(PUBLISH_SITES.map((site) => [site, defaultSiteAccount(site)])) as SiteAccounts
}

export function enabledSites(group: GroupAccount): PublishSite[] {
  return PUBLISH_SITES.filter((site) => group.sites[site].enabled)
}

export function isSiteConfigured(site: PublishSite, account: SiteAccountConfig): boolean {
  if (site === 'anibt') return account.apiKey.trim().length > 0
  if (site === 'mikan') return account.apiToken.trim().length > 0
  if (site === 'nyaa') return account.username.trim().length > 0 && account.password.length > 0
  if (site === 'acgrip') {
    return isValidAcgripApiBase(account.apiUrl) && normalizeAcgripToken(account.apiToken).length > 0
  }
  if (site === 'acgnxAsia' || site === 'acgnxGlobal') {
    return account.uid.trim().length > 0 && account.apiToken.trim().length > 0
  }
  return account.cookies.length > 0
}

/** 返回账号配置中第一个缺失项；空串表示具备执行站点检查/发布所需的最低配置。 */
export function siteConfigurationError(site: PublishSite, account: SiteAccountConfig): string {
  if (site === 'anibt') return account.apiKey.trim() ? '' : '请先填写 API Key'
  if (site === 'mikan') return account.apiToken.trim() ? '' : '请先填写 API Token'
  if (site === 'nyaa') {
    const hasCredentials = account.username.trim().length > 0 && account.password.length > 0
    return hasCredentials ? '' : '请先填写用户名和密码'
  }
  if (site === 'acgrip') {
    if (!isValidAcgripApiBase(account.apiUrl)) {
      return 'ACG.RIP API 地址仅支持官方生产（/api/ncp/publish/v1）或沙盒（/api/ncp/sandbox/v1）地址'
    }
    return normalizeAcgripToken(account.apiToken) ? '' : '请先填写 API Token'
  }
  if (site === 'acgnxAsia' || site === 'acgnxGlobal') {
    if (!account.uid.trim()) return '请先填写 UID'
    return account.apiToken.trim() ? '' : '请先填写 API Token'
  }
  return account.cookies.length > 0 ? '' : '请先完成网页登录并保存 Cookie'
}

/** BT发布管理中，该站点是否具备扫描所需凭据。 */
export function isSiteManageScanReady(site: BtManageSite, account: SiteAccountConfig): boolean {
  if (site === 'anibt') return account.apiKey.trim().length > 0 || account.slug.trim().length > 0
  if (site === 'acgrip') return isValidAcgripApiBase(account.apiUrl) && normalizeAcgripToken(account.apiToken).length > 0
  if (site === 'nyaa') return account.cookies.length > 0 || account.username.trim().length > 0
  return account.cookies.length > 0
}

/** BT发布管理中，该站点是否具备执行删除所需的凭据/权限。 */
export function siteManageDeleteError(site: BtManageSite, account: SiteAccountConfig): string {
  if (site === 'anibt') {
    if (!account.apiKey.trim()) return '请先配置 AniBT API Key'
    if (account.scopes.length > 0 && !account.scopes.includes('releases:delete')) {
      return '该组 AniBT API Key 未勾选 releases:delete 权限'
    }
    return ''
  }
  if (site === 'acgrip') {
    if (!isValidAcgripApiBase(account.apiUrl)) {
      return 'ACG.RIP API 地址无效，请使用官方生产或沙盒地址'
    }
    return normalizeAcgripToken(account.apiToken) ? '' : '请先在站点账号中填写 ACG.RIP API Token'
  }
  if (site === 'nyaa') {
    return account.cookies.length > 0 ? '' : '请先在站点账号中通过“打开网页登录”登录 Nyaa'
  }
  if (site === 'mikan') {
    return account.cookies.length > 0 ? '' : '请先在站点账号中登录蜜柑计划网页账号'
  }
  if (site === 'acgnxAsia' || site === 'acgnxGlobal') {
    return account.cookies.length > 0 ? '' : '请先在站点账号中通过“打开网页登录”登录末日动漫'
  }
  return account.cookies.length > 0 ? '' : '请先在站点账号中登录该站点并保存 Cookie'
}

export function isBtManageSite(site: string): site is BtManageSite {
  return (BT_MANAGE_SITES as readonly string[]).includes(site)
}
