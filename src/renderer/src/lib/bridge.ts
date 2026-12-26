import { sanitizeAppData } from '@shared/store-doc.ts'
import type { AppData, GroupAccount, LocalPublishPayload, PublishSite, SiteAccountConfig, SiteConnectionResult } from '@shared/types.ts'
import { Covers, Desktop, Network, Storage, Torrents } from '../mygo.ts'
import * as services from './services.ts'
import * as btManage from './bt-manage.ts'
import { initWeb, mergeSession, web } from './web.ts'

let groups: GroupAccount[] = []
let pending: Promise<unknown> = Promise.resolve()

function save(data: AppData, target = '') {
  const clean = sanitizeAppData(data)
  const result = pending.then(async () => {
    await mergeSession(clean)
    const directory = await Storage.save({ ...clean }, target)
    groups = clean.groups
    await Network.apply(clean.settings.proxy)
    return directory
  })
  pending = result.catch(() => undefined)
  return result
}

const api = Object.freeze({
  async loadStore() {
    const data = sanitizeAppData(await Storage.load())
    groups = structuredClone(data.groups)
    await Network.apply(data.settings.proxy)
    initWeb(data)
    return data
  },
  async saveStore(data: AppData) { await save(data) },
  openConfigDir: Storage.openDir,
  getConfigDir: Storage.dir,
  pickConfigDir: async () => await Storage.pickDir() || null,
  changeConfigDir: (directory: string, data: AppData) => save(data, directory),
  listFonts: Desktop.fonts,
  minimizeWindow: () => Desktop.window('minimize'),
  toggleMaximizeWindow: () => Desktop.window('maximize'),
  closeWindow: () => Desktop.window('close'),
  pickTorrents: async () => services.parseFiles(await Torrents.pick()),
  addTorrentBytes: services.addTorrentBytes,
  removeTorrent: services.removeTorrent,
  anibtWhoami: services.anibtWhoami,
  anibtGroupMe: services.anibtGroupMe,
  anibtBgmSearch: services.anibtBgmSearch,
  anibtBgmDetails: services.anibtBgmDetails,
  anibtPublish: services.anibtPublish,
  anibtDeleteRelease: (key: string, id: string) => services.deletion(key, id, false),
  anibtDeletionStatus: (key: string, id: string) => services.deletion(key, id, true),
  ...web,
  localPublish: async (payload: LocalPublishPayload, snapshot?: GroupAccount) => {
    await pending
    return services.localPublish(payload, snapshot ? [snapshot] : groups)
  },
  removeLocalArchive: Torrents.removeArchive,
  loginSite: services.loginSite,
  openSiteLogin: (group: string, site: PublishSite, account: SiteAccountConfig) => services.loginSite(group, site, account, '', true),
  getDmhyCaptcha: services.captcha,
  clearSiteCookies: services.clearSiteCookies,
  checkSite: services.checkSite,
  searchMikan: services.searchMikan,
  findMikanBangumiId: services.findMikanBangumiId,
  applyProxy: Network.apply,
  testProxySite: async (site: PublishSite): Promise<SiteConnectionResult> => ({ site, ...await Network.testSite(site) }),
  zhconvertTraditional: services.zhconvertTraditional,
  resolveCover: Covers.resolve,
  pickCover: Covers.pick,
  scanBtAnime: btManage.scanBtAnime,
  deleteBtSiteRelease: btManage.deleteBtSiteRelease,
  deleteBtTorrentSites: btManage.deleteBtTorrentSites
})

declare global {
  interface Window { api: typeof api }
}
window.api = api
