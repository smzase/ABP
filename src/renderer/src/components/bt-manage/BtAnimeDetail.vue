<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Eraser,
  ExternalLink,
  EyeOff,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2
} from '@lucide/vue'
import { useAppStore } from '@renderer/stores/app.ts'
import { useBtManageStore } from '@renderer/stores/bt-manage.ts'
import { confirm } from '@renderer/lib/confirm.ts'
import { BT_MANAGE_SITES, type BtManagedAnime, type BtManageSite, type BtTorrentItem } from '@shared/types.ts'
import { SITE_LABELS, siteManageDeleteError } from '@shared/sites.ts'
import { groupTorrentsByEpisode, normalizeBtMatchText } from '@shared/bt-manage.ts'
import { cn } from '@renderer/lib/utils.ts'
import BtAddAnimeDialog from './BtAddAnimeDialog.vue'
import CachedCover from '@renderer/components/CachedCover.vue'
import UiBadge from '@renderer/components/ui/UiBadge.vue'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiCard from '@renderer/components/ui/UiCard.vue'
import UiCheckbox from '@renderer/components/ui/UiCheckbox.vue'
import UiCollapsible from '@renderer/components/ui/UiCollapsible.vue'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiTooltip from '@renderer/components/ui/UiTooltip.vue'

const props = defineProps<{ animeId: string }>()
const emit = defineEmits<{ back: [] }>()

const { t } = useI18n()
const router = useRouter()
const app = useAppStore()
const btManage = useBtManageStore()

const anime = computed<BtManagedAnime | undefined>(() =>
  app.data.btManagedAnimes.find(item => item.id === props.animeId)
)
const group = computed(() =>
  app.data.groups.find(item => item.id === anime.value?.groupId)
)

const editOpen = ref(false)
const keyword = ref('')
const siteFilter = ref<'all' | BtManageSite>('all')
const showDeleted = ref(true)
const selectedKeys = ref<Set<string>>(new Set())
const batchDeleting = ref(false)
const copiedHash = ref('')

watch(() => props.animeId, () => {
  keyword.value = ''
  siteFilter.value = 'all'
  selectedKeys.value = new Set()
})

const refreshing = computed(() => btManage.isRefreshing(props.animeId))

function activeSitesOf(torrent: BtTorrentItem): BtManageSite[] {
  return BT_MANAGE_SITES.filter(site => torrent.sites[site]?.status === 'active')
}

function presentSitesOf(torrent: BtTorrentItem): BtManageSite[] {
  return BT_MANAGE_SITES.filter(site => !!torrent.sites[site])
}

const siteCounts = computed(() => {
  const counts: Partial<Record<BtManageSite, number>> = {}
  for (const site of BT_MANAGE_SITES) counts[site] = 0
  for (const item of anime.value?.torrents ?? []) {
    for (const site of BT_MANAGE_SITES) {
      if (item.sites[site]?.status === 'active') counts[site] = (counts[site] ?? 0) + 1
    }
  }
  return counts
})

const hasDeletedTorrents = computed(() =>
  (anime.value?.torrents ?? []).some(item => activeSitesOf(item).length === 0)
)

const filteredTorrents = computed(() => {
  const list = anime.value?.torrents ?? []
  const q = normalizeBtMatchText(keyword.value)
  return list.filter(item => {
    const active = activeSitesOf(item)
    if (!showDeleted.value && active.length === 0) return false
    if (siteFilter.value !== 'all') {
      const rel = item.sites[siteFilter.value]
      if (!rel || (!showDeleted.value && rel.status !== 'active')) return false
    }
    if (q) {
      const hay = normalizeBtMatchText(`${item.title} ${item.episodeKey} ${item.infoHash}`)
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const episodeGroups = computed(() => groupTorrentsByEpisode(filteredTorrents.value))

const activeTotal = computed(() =>
  (anime.value?.torrents ?? []).filter(item => activeSitesOf(item).length > 0).length
)

const selectedTorrents = computed(() =>
  filteredTorrents.value.filter(item => selectedKeys.value.has(item.key))
)

const selectedActiveTorrents = computed(() =>
  selectedTorrents.value.filter(item => activeSitesOf(item).length > 0)
)

function siteDeleteDisabledReason(site: BtManageSite): string {
  if (!group.value) return t('btManage.missingGroup')
  return siteManageDeleteError(site, group.value.sites[site])
}

function deletableActiveSitesOf(torrent: BtTorrentItem): BtManageSite[] {
  return activeSitesOf(torrent).filter(site => !siteDeleteDisabledReason(site))
}

function toggleKey(key: string): void {
  const next = new Set(selectedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedKeys.value = next
}

function keysInEpisode(torrents: BtTorrentItem[]): string[] {
  return torrents.map(item => item.key)
}

function episodeCheckState(torrents: BtTorrentItem[]): 'all' | 'some' | 'none' {
  const keys = keysInEpisode(torrents)
  if (keys.length === 0) return 'none'
  let checked = 0
  for (const key of keys) {
    if (selectedKeys.value.has(key)) checked++
  }
  if (checked === 0) return 'none'
  return checked === keys.length ? 'all' : 'some'
}

function toggleEpisode(torrents: BtTorrentItem[]): void {
  const keys = keysInEpisode(torrents)
  if (keys.length === 0) return
  const next = new Set(selectedKeys.value)
  if (episodeCheckState(torrents) === 'all') {
    for (const key of keys) next.delete(key)
  } else {
    for (const key of keys) next.add(key)
  }
  selectedKeys.value = next
}

function formatTime(ts: number | null): string {
  if (!ts) return t('btManage.neverSynced')
  return new Date(ts).toLocaleString()
}

function episodeTitle(key: string): string {
  if (!key) return t('btManage.episodeUnknown')
  if (/^\d+(?:\.\d+)?$/.test(key)) return t('btManage.episodeNum', { ep: key })
  return key
}

async function copyHash(hash: string): Promise<void> {
  if (!hash) return
  try {
    await navigator.clipboard.writeText(hash)
    copiedHash.value = hash
    setTimeout(() => {
      if (copiedHash.value === hash) copiedHash.value = ''
    }, 1500)
  } catch {
    // ignore clipboard permission error
  }
}

async function deleteSingleSite(torrent: BtTorrentItem, site: BtManageSite): Promise<void> {
  const reason = siteDeleteDisabledReason(site)
  if (reason) return
  const ok = await confirm({
    title: t('btManage.deleteSiteConfirmTitle', { site: SITE_LABELS[site] }),
    description: t('btManage.deleteSiteConfirmDesc', { site: SITE_LABELS[site], title: torrent.title }),
    destructive: true
  })
  if (!ok) return
  await btManage.deleteTorrentSites(props.animeId, torrent.key, [site])
}

async function deleteAllSites(torrent: BtTorrentItem): Promise<void> {
  const targets = deletableActiveSitesOf(torrent)
  if (!targets.length) return
  const skipped = activeSitesOf(torrent).filter(site => !targets.includes(site))
  const siteList = targets.map(site => SITE_LABELS[site]).join('、')
  const skippedNote = skipped.length
    ? `\n\n${t('btManage.deleteSkippedSitesNote', { sites: skipped.map(site => SITE_LABELS[site]).join('、') })}`
    : ''
  const ok = await confirm({
    title: t('btManage.deleteAllConfirmTitle', { count: targets.length }),
    description: `${t('btManage.deleteAllConfirmDesc', { title: torrent.title, sites: siteList })}${skippedNote}`,
    destructive: true
  })
  if (!ok) return
  await btManage.deleteTorrentSites(props.animeId, torrent.key, targets)
}

async function deleteBatchSelected(): Promise<void> {
  const targets = selectedActiveTorrents.value
  if (!targets.length || batchDeleting.value) return
  const siteOps = targets.reduce((sum, item) => sum + deletableActiveSitesOf(item).length, 0)
  if (!siteOps) return
  const ok = await confirm({
    title: t('btManage.deleteBatchConfirmTitle', { count: targets.length }),
    description: t('btManage.deleteBatchConfirmDesc', { count: targets.length, ops: siteOps }),
    destructive: true
  })
  if (!ok) return
  batchDeleting.value = true
  try {
    for (const torrent of targets) {
      const sites = deletableActiveSitesOf(torrent)
      if (sites.length) await btManage.deleteTorrentSites(props.animeId, torrent.key, sites)
    }
    selectedKeys.value = new Set()
  } finally {
    batchDeleting.value = false
  }
}

async function ignoreSingleTorrent(torrent: BtTorrentItem): Promise<void> {
  const ok = await confirm({
    title: t('btManage.ignoreTorrentConfirmTitle'),
    description: t('btManage.ignoreTorrentConfirmDesc', { title: torrent.title }),
    confirmText: t('btManage.ignoreTorrent')
  })
  if (!ok) return
  btManage.ignoreTorrents(props.animeId, [torrent.key])
  if (selectedKeys.value.has(torrent.key)) {
    const next = new Set(selectedKeys.value)
    next.delete(torrent.key)
    selectedKeys.value = next
  }
}

async function ignoreBatchSelected(): Promise<void> {
  const targets = selectedTorrents.value
  if (!targets.length || batchDeleting.value) return
  const ok = await confirm({
    title: t('btManage.ignoreBatchConfirmTitle', { count: targets.length }),
    description: t('btManage.ignoreBatchConfirmDesc', { count: targets.length }),
    confirmText: t('btManage.ignoreTorrent')
  })
  if (!ok) return
  btManage.ignoreTorrents(props.animeId, targets.map(item => item.key))
  selectedKeys.value = new Set()
}

async function removeAnime(): Promise<void> {
  if (!anime.value) return
  const ok = await confirm({
    title: t('btManage.removeAnimeConfirmTitle'),
    description: t('btManage.removeAnimeConfirmDesc', { title: anime.value.title }),
    destructive: true
  })
  if (!ok) return
  btManage.removeAnime(anime.value.id)
  emit('back')
}
</script>

<template>
  <div v-if="anime" class="flex h-full flex-col" data-probe="bt-anime-detail">
    <!-- 顶栏 -->
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5">
      <div class="flex min-w-0 items-center gap-3">
        <UiButton variant="ghost" size="sm" @click="emit('back')">
          <ArrowLeft class="h-4 w-4" />
          {{ t('common.back') }}
        </UiButton>
        <div class="flex h-11 w-8 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/40">
          <CachedCover :src="anime.coverUrl" :alt="anime.title" icon-class="h-4 w-4" />
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="truncate text-base font-semibold">{{ anime.title }}</h2>
            <UiBadge v-if="group" variant="secondary" class="shrink-0">{{ group.name }}</UiBadge>
          </div>
          <div class="truncate text-xs text-muted-foreground">
            {{ t('btManage.detailMeta', { episodes: episodeGroups.length, torrents: activeTotal, synced: formatTime(anime.lastSyncedAt) }) }}
          </div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <UiButton variant="outline" size="sm" :disabled="refreshing" @click="editOpen = true">
          <Pencil class="h-3.5 w-3.5" />
          {{ t('btManage.editInfo') }}
        </UiButton>
        <UiButton variant="outline" size="sm" data-probe="bt-refresh-anime" :disabled="refreshing" @click="void btManage.refreshAnime(anime.id, { interactive: true })">
          <RefreshCw class="h-3.5 w-3.5" :class="refreshing ? 'animate-spin' : ''" />
          {{ refreshing ? t('btManage.refreshing') : t('btManage.refresh') }}
        </UiButton>
        <UiButton v-if="hasDeletedTorrents" variant="outline" size="sm" @click="btManage.cleanupDeleted(anime.id)">
          <Eraser class="h-3.5 w-3.5" />
          {{ t('btManage.cleanupDeleted') }}
        </UiButton>
        <UiButton variant="ghost" size="sm" class="text-destructive hover:bg-destructive/10 hover:text-destructive" @click="void removeAnime()">
          <Trash2 class="h-3.5 w-3.5" />
          {{ t('btManage.removeAnime') }}
        </UiButton>
      </div>
    </div>

    <!-- 站点状态与筛选工具栏 -->
    <div class="flex shrink-0 flex-col gap-2 border-b bg-muted/20 px-4 py-2.5">
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class="cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors"
          :class="cn(siteFilter === 'all' ? 'border-primary bg-primary/10 font-medium text-primary' : 'bg-card text-muted-foreground hover:bg-accent')"
          @click="siteFilter = 'all'"
        >
          {{ t('common.all') }} ({{ activeTotal }})
        </button>
        <template v-for="site in BT_MANAGE_SITES" :key="site">
          <UiTooltip v-if="anime.siteErrors[site]" :content="anime.siteErrors[site]!">
            <button
              type="button"
              class="flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 dark:text-amber-400"
              @click="siteFilter = siteFilter === site ? 'all' : site"
            >
              <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
              {{ SITE_LABELS[site] }}
              <span v-if="siteCounts[site]">({{ siteCounts[site] }})</span>
            </button>
          </UiTooltip>
          <button
            v-else
            type="button"
            class="cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors"
            :class="cn(
              siteFilter === site
                ? 'border-primary bg-primary/10 font-medium text-primary'
                : (siteCounts[site] ?? 0) > 0
                  ? 'bg-card text-foreground hover:bg-accent'
                  : 'bg-card/60 text-muted-foreground/60 hover:bg-accent'
            )"
            @click="siteFilter = siteFilter === site ? 'all' : site"
          >
            {{ SITE_LABELS[site] }} ({{ siteCounts[site] ?? 0 }})
          </button>
        </template>

        <button
          v-if="Object.keys(anime.siteErrors).length > 0"
          type="button"
          class="ml-auto cursor-pointer text-xs text-primary hover:underline"
          @click="void router.push({ name: 'accounts' })"
        >
          {{ t('btManage.goToAccounts') }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div class="relative min-w-48 flex-1 max-w-sm">
          <Search class="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <UiInput v-model="keyword" class="h-8 pl-8 text-xs" :placeholder="t('btManage.filterTorrentsPlaceholder')" />
        </div>
        <label class="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <UiCheckbox v-model="showDeleted" />
          {{ t('btManage.showDeleted') }}
        </label>
        <div v-if="selectedTorrents.length > 0" class="ml-auto flex items-center gap-2">
          <span class="text-xs text-muted-foreground">{{ t('btManage.selectedCount', { count: selectedTorrents.length }) }}</span>
          <UiButton variant="outline" size="sm" data-probe="bt-batch-ignore" :disabled="batchDeleting" @click="void ignoreBatchSelected()">
            <EyeOff class="h-3.5 w-3.5" />
            {{ t('btManage.ignoreSelected') }}
          </UiButton>
          <UiButton v-if="selectedActiveTorrents.length > 0" variant="destructive" size="sm" :disabled="batchDeleting" @click="void deleteBatchSelected()">
            <Loader2 v-if="batchDeleting" class="h-3.5 w-3.5 animate-spin" />
            <Trash2 v-else class="h-3.5 w-3.5" />
            {{ t('btManage.deleteSelectedAllSites') }}
          </UiButton>
          <UiButton variant="ghost" size="sm" @click="selectedKeys = new Set()">{{ t('common.cancel') }}</UiButton>
        </div>
      </div>
    </div>

    <!-- 各集列表 -->
    <div class="min-h-0 flex-1 overflow-y-auto p-4">
      <div v-if="episodeGroups.length === 0" class="py-16 text-center text-sm text-muted-foreground">
        {{ t('btManage.noMatchingTorrents') }}
      </div>

      <UiCollapsible
        v-for="ep in episodeGroups"
        :key="ep.episodeKey || '_unknown'"
        :title="episodeTitle(ep.episodeKey)"
        default-open
        class="mb-2"
      >
        <template #leading>
          <UiCheckbox
            class="ml-1"
            data-probe="bt-episode-checkbox"
            :disabled="keysInEpisode(ep.torrents).length === 0"
            :model-value="episodeCheckState(ep.torrents) === 'all' ? true : episodeCheckState(ep.torrents) === 'some' ? 'indeterminate' : false"
            @update:model-value="toggleEpisode(ep.torrents)"
          />
        </template>
        <template #badge>
          <UiBadge variant="secondary" class="ml-1">{{ ep.torrents.length }}</UiBadge>
        </template>

        <div class="flex flex-col gap-2">
          <UiCard
            v-for="torrent in ep.torrents"
            :key="torrent.key"
            class="p-3"
            :class="activeSitesOf(torrent).length === 0 ? 'opacity-60' : ''"
            :data-torrent-key="torrent.key"
          >
            <div class="flex items-start gap-3">
              <UiCheckbox
                class="mt-1"
                :model-value="selectedKeys.has(torrent.key)"
                @update:model-value="toggleKey(torrent.key)"
              />
              <div class="min-w-0 flex-1">
                <div class="select-text text-sm font-medium leading-snug break-all">
                  {{ torrent.title }}
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                  <span v-if="torrent.sizeText">{{ torrent.sizeText }}</span>
                  <span v-if="torrent.publishedAt">{{ formatTime(torrent.publishedAt) }}</span>
                  <button
                    v-if="torrent.infoHash"
                    type="button"
                    class="inline-flex cursor-pointer items-center gap-1 font-mono hover:text-foreground"
                    :title="torrent.infoHash"
                    @click="void copyHash(torrent.infoHash)"
                  >
                    <Check v-if="copiedHash === torrent.infoHash" class="h-3 w-3 text-green-600" />
                    <Copy v-else class="h-3 w-3" />
                    {{ torrent.infoHash.slice(0, 12) }}
                  </button>
                </div>

                <!-- 站点列表：每个站点支持跳转与单独删除 -->
                <div class="mt-2.5 flex flex-wrap gap-2">
                  <div
                    v-for="site in presentSitesOf(torrent)"
                    :key="site"
                    class="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs"
                    :class="cn(
                      torrent.sites[site]?.status === 'deleted'
                        ? 'border-border/60 bg-muted/40 text-muted-foreground line-through'
                        : torrent.sites[site]?.lastError
                          ? 'border-destructive/50 bg-destructive/5'
                          : 'bg-background'
                    )"
                    :data-site-chip="site"
                  >
                    <a
                      v-if="torrent.sites[site]?.url"
                      :href="torrent.sites[site]!.url"
                      target="_blank"
                      rel="noreferrer"
                      class="inline-flex items-center gap-1 font-medium hover:text-primary hover:underline"
                    >
                      {{ SITE_LABELS[site] }}
                      <ExternalLink class="h-3 w-3 opacity-70" />
                    </a>
                    <span v-else class="font-medium">{{ SITE_LABELS[site] }}</span>

                    <UiBadge v-if="torrent.sites[site]?.status === 'deleted'" variant="secondary" class="px-1 py-0 text-[10px] no-underline">
                      {{ t('records.deleted') }}
                    </UiBadge>
                    <template v-else>
                      <Loader2 v-if="btManage.isDeleting(anime.id, torrent.key, site)" class="h-3.5 w-3.5 animate-spin text-destructive" />
                      <UiTooltip
                        v-else
                        :content="siteDeleteDisabledReason(site) || t('btManage.deleteOneSiteHint', { site: SITE_LABELS[site] })"
                      >
                        <button
                          type="button"
                          class="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-35"
                          :disabled="!!siteDeleteDisabledReason(site) || btManage.isDeleting(anime.id, torrent.key)"
                          :data-delete-site="site"
                          @click="void deleteSingleSite(torrent, site)"
                        >
                          <Trash2 class="h-3 w-3" />
                        </button>
                      </UiTooltip>
                    </template>

                    <UiTooltip v-if="torrent.sites[site]?.lastError" :content="torrent.sites[site]!.lastError!">
                      <AlertTriangle class="h-3.5 w-3.5 shrink-0 text-destructive" />
                    </UiTooltip>
                  </div>
                </div>

                <!-- 若有站点删除报错，内联提示方便查看 -->
                <div
                  v-for="site in presentSitesOf(torrent).filter(s => torrent.sites[s]?.lastError)"
                  :key="`err-${site}`"
                  class="mt-1.5 text-xs text-destructive break-all"
                >
                  {{ SITE_LABELS[site] }}：{{ torrent.sites[site]?.lastError }}
                </div>
              </div>

              <!-- 删除全部站点与本地移出列表按钮 -->
              <div class="flex shrink-0 items-center gap-1.5">
                <UiButton
                  v-if="activeSitesOf(torrent).length > 0"
                  variant="destructive"
                  size="sm"
                  data-probe="bt-delete-all-sites"
                  :disabled="deletableActiveSitesOf(torrent).length === 0 || btManage.isDeleting(anime.id, torrent.key) || batchDeleting"
                  @click="void deleteAllSites(torrent)"
                >
                  <Loader2 v-if="btManage.isDeleting(anime.id, torrent.key)" class="h-3.5 w-3.5 animate-spin" />
                  <Trash2 v-else class="h-3.5 w-3.5" />
                  {{ t('btManage.deleteAllSites', { count: deletableActiveSitesOf(torrent).length }) }}
                </UiButton>
                <UiBadge v-else variant="secondary">{{ t('records.deleted') }}</UiBadge>
                <UiTooltip :content="t('btManage.ignoreTorrentHint')">
                  <UiButton
                    variant="ghost"
                    size="icon"
                    class="h-7 w-7 text-muted-foreground hover:text-foreground"
                    data-probe="bt-ignore-torrent"
                    :disabled="btManage.isDeleting(anime.id, torrent.key) || batchDeleting"
                    :aria-label="t('btManage.ignoreTorrent')"
                    @click="void ignoreSingleTorrent(torrent)"
                  >
                    <EyeOff class="h-3.5 w-3.5" />
                  </UiButton>
                </UiTooltip>
              </div>
            </div>
          </UiCard>
        </div>
      </UiCollapsible>
    </div>

    <BtAddAnimeDialog v-model:open="editOpen" :editing="anime" />
  </div>
</template>
