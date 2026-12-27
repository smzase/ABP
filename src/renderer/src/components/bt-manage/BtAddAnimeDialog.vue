<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Film,
  ImagePlus,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  XCircle
} from '@lucide/vue'
import { useAppStore } from '@renderer/stores/app.ts'
import { useBtManageStore } from '@renderer/stores/bt-manage.ts'
import { genId, cn } from '@renderer/lib/utils.ts'
import { resolveCoverSource } from '@renderer/lib/covers.ts'
import CachedCover from '@renderer/components/CachedCover.vue'
import { BT_MANAGE_SITES, type AnimeTemplate, type BgmSearchItem, type BtManagedAnime, type BtManageSite, type BtSiteScanOutcome, type BtTorrentItem } from '@shared/types.ts'
import { isSiteManageScanReady, SITE_LABELS } from '@shared/sites.ts'
import { collectTorrentIgnoreTokens, groupTorrentsByEpisode } from '@shared/bt-manage.ts'
import UiBadge from '@renderer/components/ui/UiBadge.vue'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiCheckbox from '@renderer/components/ui/UiCheckbox.vue'
import UiDialog from '@renderer/components/ui/UiDialog.vue'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiLabel from '@renderer/components/ui/UiLabel.vue'
import UiSelect from '@renderer/components/ui/UiSelect.vue'
import UiSelectItem from '@renderer/components/ui/UiSelectItem.vue'
import UiSeparator from '@renderer/components/ui/UiSeparator.vue'
import UiTagInput from '@renderer/components/ui/UiTagInput.vue'
import UiTooltip from '@renderer/components/ui/UiTooltip.vue'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ editing?: BtManagedAnime | null }>()
const emit = defineEmits<{ saved: [animeId: string] }>()

const { t } = useI18n()
const app = useAppStore()
const btManage = useBtManageStore()

type SourceTab = 'search' | 'template' | 'manual'
const isEditMode = computed(() => !!props.editing)
const step = ref<'config' | 'scan'>('config')
const sourceTab = ref<SourceTab>('search')

// 搜索 Bangumi
const query = ref('')
const searching = ref(false)
const searchResults = ref<BgmSearchItem[]>([])
const searched = ref(false)
const searchError = ref('')
const loadingDetailId = ref<number | null>(null)
let searchDebounce: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

// 表单状态
const title = ref('')
const coverUrl = ref('')
const groupId = ref('')
const bgmId = ref<number | null>(null)
const mikanBangumiId = ref<number | null>(null)
const animeTemplateId = ref<string | null>(null)
const aliases = ref<string[]>([])
const excludeKeywords = ref<string[]>([])

// 扫描预览状态
const scanning = ref(false)
const scanError = ref('')
const siteProgress = ref<Partial<Record<BtManageSite, BtSiteScanOutcome>>>({})
const scannedTorrents = ref<BtTorrentItem[]>([])
const scannedSiteErrors = ref<Partial<Record<BtManageSite, string>>>({})
const selectedKeys = ref<Set<string>>(new Set())

const selectedGroup = computed(() => app.data.groups.find(item => item.id === groupId.value))
const readySites = computed(() => {
  const g = selectedGroup.value
  if (!g) return [] as BtManageSite[]
  return BT_MANAGE_SITES.filter(site => isSiteManageScanReady(site, g.sites[site]))
})

const canStartScan = computed(() => !!title.value.trim() && !!groupId.value && !scanning.value)
const previewEpisodes = computed(() => groupTorrentsByEpisode(scannedTorrents.value))
const selectedCount = computed(() => selectedKeys.value.size)

function resetState(): void {
  searchSeq++
  if (searchDebounce) clearTimeout(searchDebounce)
  step.value = 'config'
  sourceTab.value = 'search'
  query.value = ''
  searching.value = false
  searchResults.value = []
  searched.value = false
  searchError.value = ''
  loadingDetailId.value = null
  scanning.value = false
  scanError.value = ''
  siteProgress.value = {}
  scannedTorrents.value = []
  scannedSiteErrors.value = {}
  selectedKeys.value = new Set()

  if (props.editing) {
    title.value = props.editing.title
    coverUrl.value = props.editing.coverUrl
    groupId.value = props.editing.groupId
    bgmId.value = props.editing.bgmId
    mikanBangumiId.value = props.editing.mikanBangumiId
    animeTemplateId.value = props.editing.animeTemplateId
    aliases.value = [...props.editing.aliases]
    excludeKeywords.value = [...props.editing.excludeKeywords]
  } else {
    title.value = ''
    coverUrl.value = ''
    groupId.value = app.data.groups[0]?.id ?? ''
    bgmId.value = null
    mikanBangumiId.value = null
    animeTemplateId.value = null
    aliases.value = []
    excludeKeywords.value = []
  }
}

watch(open, value => {
  if (value) resetState()
  else {
    searchSeq++
    if (searchDebounce) clearTimeout(searchDebounce)
  }
})

onBeforeUnmount(() => {
  searchSeq++
  if (searchDebounce) clearTimeout(searchDebounce)
})

watch(query, () => {
  searchSeq++
  if (searchDebounce) clearTimeout(searchDebounce)
  if (!query.value.trim()) {
    searchResults.value = []
    searched.value = false
    searching.value = false
    return
  }
  searchDebounce = setTimeout(() => void runBgmSearch(), 350)
})

async function runBgmSearch(): Promise<void> {
  if (searchDebounce) clearTimeout(searchDebounce)
  const q = query.value.trim()
  if (!q) return
  const seq = ++searchSeq
  searching.value = true
  searchError.value = ''
  try {
    const res = await window.api.anibtBgmSearch(q, 10)
    if (seq !== searchSeq || !open.value) return
    searchResults.value = res.ok ? (res.data ?? []) : []
    searchError.value = res.ok ? '' : (res.error ?? '')
    searched.value = true
  } catch (error) {
    if (seq !== searchSeq) return
    searchResults.value = []
    searched.value = true
    searchError.value = String(error)
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

function mergeAliases(next: string[]): string[] {
  return [...new Set(next.map(item => item.trim()).filter(Boolean))]
}

async function pickBgmItem(item: BgmSearchItem): Promise<void> {
  if (loadingDetailId.value !== null) return
  loadingDetailId.value = item.bgmId
  try {
    const detail = await window.api.anibtBgmDetails(item.bgmId).catch(() => null)
    const data = detail?.ok ? detail.data : undefined
    const primary = data?.nameCn || item.nameCn || data?.name || item.name || ''
    title.value = primary
    bgmId.value = item.bgmId
    coverUrl.value = data?.image || item.image || ''
    animeTemplateId.value = app.data.animeTemplates.find(tpl => tpl.bgmId === item.bgmId)?.id ?? null
    const linkedTpl = animeTemplateId.value
      ? app.data.animeTemplates.find(tpl => tpl.id === animeTemplateId.value)
      : undefined
    if (linkedTpl?.groupId) groupId.value = linkedTpl.groupId
    mikanBangumiId.value = linkedTpl?.mikanBangumiId ?? null
    aliases.value = mergeAliases([
      primary,
      ...(linkedTpl ? Object.values(linkedTpl.names) : []),
      item.name,
      item.nameCn,
      ...(data?.aliases ?? [])
    ])
  } finally {
    loadingDetailId.value = null
  }
}

async function pickTemplate(tpl: AnimeTemplate): Promise<void> {
  const primary = tpl.names.zh || tpl.names.zhTw || tpl.names.native || tpl.names.romaji || tpl.names.en || ''
  title.value = primary
  groupId.value = tpl.groupId || app.data.groups[0]?.id || ''
  bgmId.value = tpl.bgmId
  mikanBangumiId.value = tpl.mikanBangumiId
  animeTemplateId.value = tpl.id
  aliases.value = mergeAliases(Object.values(tpl.names))
  coverUrl.value = ''
  if (tpl.bgmId) {
    loadingDetailId.value = tpl.bgmId
    try {
      const detail = await window.api.anibtBgmDetails(tpl.bgmId).catch(() => null)
      if (detail?.ok && detail.data) {
        if (detail.data.image) coverUrl.value = detail.data.image
        aliases.value = mergeAliases([...aliases.value, ...(detail.data.aliases ?? [])])
      }
    } finally {
      loadingDetailId.value = null
    }
  }
}

async function startScan(): Promise<void> {
  if (!canStartScan.value) return
  step.value = 'scan'
  scanning.value = true
  scanError.value = ''
  siteProgress.value = {}
  scannedTorrents.value = []
  scannedSiteErrors.value = {}
  selectedKeys.value = new Set()
  try {
    const summary = await btManage.previewScan({
      groupId: groupId.value,
      title: title.value.trim(),
      aliases: mergeAliases([title.value, ...aliases.value]),
      excludeKeywords: mergeAliases(excludeKeywords.value),
      bgmId: bgmId.value,
      onSiteProgress: outcome => {
        siteProgress.value = { ...siteProgress.value, [outcome.site]: outcome }
      }
    })
    scannedTorrents.value = summary.torrents
    scannedSiteErrors.value = summary.siteErrors
    selectedKeys.value = new Set(summary.torrents.map(item => item.key))
  } catch (error) {
    scanError.value = String(error)
  } finally {
    scanning.value = false
  }
}

function toggleTorrentKey(key: string): void {
  const next = new Set(selectedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedKeys.value = next
}

function previewEpisodeState(torrents: BtTorrentItem[]): 'all' | 'some' | 'none' {
  if (torrents.length === 0) return 'none'
  let checked = 0
  for (const item of torrents) {
    if (selectedKeys.value.has(item.key)) checked++
  }
  if (checked === 0) return 'none'
  return checked === torrents.length ? 'all' : 'some'
}

function togglePreviewEpisode(torrents: BtTorrentItem[]): void {
  const next = new Set(selectedKeys.value)
  if (previewEpisodeState(torrents) === 'all') {
    for (const item of torrents) next.delete(item.key)
  } else {
    for (const item of torrents) next.add(item.key)
  }
  selectedKeys.value = next
}

function toggleSelectAll(select: boolean): void {
  selectedKeys.value = select ? new Set(scannedTorrents.value.map(item => item.key)) : new Set()
}

async function pickLocalCover(): Promise<void> {
  try {
    const refUrl = await window.api.pickCover()
    if (refUrl) coverUrl.value = refUrl
  } catch {
    // ignore picker error
  }
}

function confirmAdd(): void {
  const now = Date.now()
  const chosen = scannedTorrents.value.filter(item => selectedKeys.value.has(item.key))
  const unchecked = scannedTorrents.value.filter(item => !selectedKeys.value.has(item.key))
  const ignoredTorrentKeys = [...new Set(unchecked.flatMap(collectTorrentIgnoreTokens))]
  const nextCover = coverUrl.value.trim()
  const anime: BtManagedAnime = {
    id: genId(),
    groupId: groupId.value,
    animeTemplateId: animeTemplateId.value,
    bgmId: bgmId.value,
    mikanBangumiId: mikanBangumiId.value,
    title: title.value.trim(),
    coverUrl: nextCover,
    aliases: mergeAliases([title.value, ...aliases.value]),
    excludeKeywords: mergeAliases(excludeKeywords.value),
    ignoredTorrentKeys,
    lastSyncedAt: now,
    siteErrors: { ...scannedSiteErrors.value },
    torrents: chosen,
    createdAt: now,
    updatedAt: now
  }
  btManage.addAnime(anime)
  if (nextCover) void resolveCoverSource(nextCover)
  open.value = false
  emit('saved', anime.id)
}

function saveEdit(refreshAfter = false): void {
  if (!props.editing || !title.value.trim() || !groupId.value) return
  const id = props.editing.id
  const nextCover = coverUrl.value.trim()
  btManage.updateAnime(id, {
    title: title.value.trim(),
    coverUrl: nextCover,
    groupId: groupId.value,
    bgmId: bgmId.value,
    mikanBangumiId: mikanBangumiId.value,
    aliases: mergeAliases([title.value, ...aliases.value]),
    excludeKeywords: mergeAliases(excludeKeywords.value)
  })
  if (nextCover) void resolveCoverSource(nextCover)
  open.value = false
  emit('saved', id)
  if (refreshAfter) void btManage.refreshAnime(id, { interactive: true })
}

function activeSitesOf(torrent: BtTorrentItem): BtManageSite[] {
  return BT_MANAGE_SITES.filter(site => torrent.sites[site]?.status === 'active')
}

function episodeTitle(key: string): string {
  if (!key) return t('btManage.episodeUnknown')
  if (/^\d+(?:\.\d+)?$/.test(key)) return t('btManage.episodeNum', { ep: key })
  return key
}
</script>

<template>
  <UiDialog
    v-model:open="open"
    :title="isEditMode ? t('btManage.editAnime') : (step === 'config' ? t('btManage.addAnime') : t('btManage.scanPreviewTitle'))"
    class="max-w-3xl"
  >
    <!-- 第一步（或编辑模式）：选择来源 + 修正番剧名与别名 -->
    <div v-if="step === 'config'" class="flex min-w-0 flex-col gap-4" data-probe="bt-add-config">
      <template v-if="!isEditMode">
        <div class="flex items-center gap-1 rounded-lg bg-secondary p-1 w-fit">
          <button
            v-for="tab in (['search', 'template', 'manual'] as const)"
            :key="tab"
            type="button"
            class="cursor-pointer rounded-md px-3 py-1.5 text-xs transition-colors"
            :class="cn(sourceTab === tab ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')"
            @click="sourceTab = tab"
          >
            {{ t(`btManage.source.${tab}`) }}
          </button>
        </div>

        <!-- Bangumi 搜索 -->
        <div v-if="sourceTab === 'search'" class="flex flex-col gap-2">
          <div class="flex gap-2">
            <UiInput
              v-model="query"
              data-probe="bt-bgm-search"
              :placeholder="t('tpl.searchPlaceholder')"
              @keydown.enter="runBgmSearch"
            />
            <UiButton variant="secondary" :disabled="searching" @click="runBgmSearch">
              <Loader2 v-if="searching" class="h-4 w-4 animate-spin" />
              <Search v-else class="h-4 w-4" />
            </UiButton>
          </div>
          <div class="max-h-48 overflow-y-auto rounded-md border">
            <div v-if="!searched && searchResults.length === 0" class="p-3 text-center text-xs text-muted-foreground">
              {{ t('tpl.searchEmpty') }}
            </div>
            <button
              v-for="item in searchResults"
              :key="item.bgmId"
              type="button"
              class="flex w-full cursor-pointer items-center gap-3 border-b px-3 py-2 text-left last:border-b-0 hover:bg-accent"
              :class="bgmId === item.bgmId ? 'bg-primary/10' : ''"
              :disabled="loadingDetailId !== null"
              @click="void pickBgmItem(item)"
            >
              <img v-if="item.image" :src="item.image" draggable="false" class="h-12 w-9 shrink-0 select-none rounded object-cover [-webkit-user-drag:none]" loading="lazy" @dragstart.prevent />
              <div v-else class="flex h-12 w-9 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
                <Film class="h-4 w-4" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium">{{ item.nameCn || item.name }}</div>
                <div class="truncate text-xs text-muted-foreground">{{ item.name }} · bgm:{{ item.bgmId }}</div>
              </div>
              <Loader2 v-if="loadingDetailId === item.bgmId" class="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
              <Check v-else-if="bgmId === item.bgmId" class="h-4 w-4 shrink-0 text-primary" />
            </button>
            <div v-if="searchError" class="p-3 text-center text-xs text-destructive">{{ searchError }}</div>
            <div v-else-if="searched && searchResults.length === 0" class="p-3 text-center text-xs text-muted-foreground">
              {{ t('common.empty') }}
            </div>
          </div>
        </div>

        <!-- 从已有番剧模板导入 -->
        <div v-else-if="sourceTab === 'template'" class="max-h-48 overflow-y-auto rounded-md border">
          <div v-if="app.data.animeTemplates.length === 0" class="p-4 text-center text-xs text-muted-foreground">
            {{ t('common.empty') }}
          </div>
          <button
            v-for="tpl in app.data.animeTemplates"
            :key="tpl.id"
            type="button"
            class="flex w-full cursor-pointer items-center justify-between gap-2 border-b px-3 py-2 text-left text-sm last:border-b-0 hover:bg-accent"
            :class="animeTemplateId === tpl.id ? 'bg-primary/10' : ''"
            @click="void pickTemplate(tpl)"
          >
            <div class="min-w-0">
              <div class="truncate font-medium">{{ tpl.names.zh || tpl.names.native || `bgm:${tpl.bgmId ?? '?'}` }}</div>
              <div class="truncate text-xs text-muted-foreground">
                {{ [tpl.bgmId ? `bgm:${tpl.bgmId}` : '', tpl.names.native, tpl.names.romaji].filter(Boolean).join(' · ') }}
              </div>
            </div>
            <Check v-if="animeTemplateId === tpl.id" class="h-4 w-4 shrink-0 text-primary" />
          </button>
        </div>

        <UiSeparator />
      </template>

      <!-- 番剧配置表单 -->
      <div class="flex gap-4">
        <div class="flex h-36 w-24 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40">
          <CachedCover :src="coverUrl" :alt="title" icon-class="h-6 w-6" />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-3">
          <div class="grid gap-3 md:grid-cols-2">
            <div class="flex flex-col gap-1.5">
              <UiLabel>{{ t('btManage.animeTitle') }} *</UiLabel>
              <UiInput v-model="title" data-probe="bt-anime-title" :placeholder="t('btManage.animeTitlePlaceholder')" />
            </div>
            <div class="flex flex-col gap-1.5">
              <UiLabel>{{ t('tpl.publishGroup') }} *</UiLabel>
              <UiSelect v-model="groupId" :placeholder="t('tpl.needGroup')">
                <UiSelectItem v-for="g in app.data.groups" :key="g.id" :value="g.id">{{ g.name }}</UiSelectItem>
                <div v-if="app.data.groups.length === 0" class="px-2 py-1.5 text-xs text-muted-foreground">{{ t('common.empty') }}</div>
              </UiSelect>
            </div>
          </div>

          <div class="flex flex-col gap-1.5">
            <UiLabel>{{ t('btManage.coverUrl') }}（{{ t('common.optional') }}）</UiLabel>
            <div class="flex gap-2">
              <UiInput v-model="coverUrl" class="flex-1" :placeholder="t('btManage.coverUrlPlaceholder')" />
              <UiTooltip :content="t('records.pickLocalCover')">
                <UiButton variant="outline" size="icon" class="h-9 w-9 shrink-0" @click="void pickLocalCover()">
                  <ImagePlus class="h-4 w-4" />
                </UiButton>
              </UiTooltip>
            </div>
          </div>
        </div>
      </div>

      <div class="flex min-w-0 flex-col gap-1.5">
        <UiLabel>{{ t('btManage.aliases') }}</UiLabel>
        <UiTagInput v-model="aliases" data-probe="bt-anime-aliases" :placeholder="t('btManage.aliasesPlaceholder')" />
        <p class="text-xs text-muted-foreground">{{ t('btManage.aliasesHint') }}</p>
      </div>

      <div class="flex min-w-0 flex-col gap-1.5">
        <UiLabel>{{ t('btManage.excludeKeywords') }}（{{ t('common.optional') }}）</UiLabel>
        <UiTagInput v-model="excludeKeywords" data-probe="bt-anime-excludes" :placeholder="t('btManage.excludeKeywordsPlaceholder')" />
        <p class="text-xs text-muted-foreground">{{ t('btManage.excludeKeywordsHint') }}</p>
      </div>

      <div
        v-if="isEditMode && editing && editing.ignoredTorrentKeys.length > 0"
        class="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs"
      >
        <span class="text-muted-foreground">{{ t('btManage.ignoredTorrentsNote') }}</span>
        <UiButton
          variant="outline"
          size="sm"
          class="shrink-0"
          data-probe="bt-clear-ignored"
          @click="btManage.clearIgnoredTorrents(editing.id)"
        >
          {{ t('btManage.clearIgnoredTorrents') }}
        </UiButton>
      </div>

      <!-- 当前发布组已配置的可扫描站点概览 -->
      <div v-if="selectedGroup" class="rounded-md border bg-muted/20 p-3">
        <div class="mb-2 text-xs font-medium text-muted-foreground">{{ t('btManage.readySitesHint') }}</div>
        <div class="flex flex-wrap gap-1.5">
          <UiBadge
            v-for="site in BT_MANAGE_SITES"
            :key="site"
            :variant="readySites.includes(site) ? 'default' : 'secondary'"
            :class="!readySites.includes(site) ? 'opacity-50' : ''"
          >
            {{ SITE_LABELS[site] }}
          </UiBadge>
        </div>
        <p v-if="readySites.length === 0" class="mt-2 text-xs text-amber-600">
          {{ t('btManage.noReadySitesWarning') }}
        </p>
      </div>

      <div class="flex justify-end gap-2 pt-1">
        <UiButton variant="outline" @click="open = false">{{ t('common.cancel') }}</UiButton>
        <template v-if="isEditMode">
          <UiButton variant="outline" :disabled="!title.trim() || !groupId" @click="saveEdit(false)">
            {{ t('common.save') }}
          </UiButton>
          <UiButton :disabled="!title.trim() || !groupId" @click="saveEdit(true)">
            <RefreshCw class="h-4 w-4" />
            {{ t('btManage.saveAndRefresh') }}
          </UiButton>
        </template>
        <UiButton v-else data-probe="bt-start-scan" :disabled="!canStartScan" @click="void startScan()">
          <Sparkles class="h-4 w-4" />
          {{ t('btManage.startScan') }}
        </UiButton>
      </div>
    </div>

    <!-- 第二步：扫描进度与结果确认 -->
    <div v-else class="flex min-w-0 flex-col gap-4" data-probe="bt-scan-preview">
      <!-- 站点进度条 -->
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div
          v-for="site in BT_MANAGE_SITES"
          :key="site"
          class="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs"
        >
          <span class="truncate font-medium">{{ SITE_LABELS[site] }}</span>
          <Loader2 v-if="scanning && !siteProgress[site]" class="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          <span v-else-if="siteProgress[site]?.skipped" class="text-muted-foreground">{{ t('btManage.skipped') }}</span>
          <span v-else-if="siteProgress[site]?.ok" class="flex items-center gap-1 text-green-600">
            <CheckCircle2 class="h-3.5 w-3.5" />{{ siteProgress[site]?.releases.length ?? 0 }}
          </span>
          <UiTooltip v-else-if="siteProgress[site]" :content="siteProgress[site]?.error || t('publish.failed')">
            <span class="flex items-center gap-1 text-destructive">
              <XCircle class="h-3.5 w-3.5" />{{ t('publish.failed') }}
            </span>
          </UiTooltip>
        </div>
      </div>

      <div v-if="scanError" class="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
        <AlertCircle class="h-4 w-4 shrink-0" />
        <span class="break-all">{{ scanError }}</span>
      </div>

      <!-- 扫描命中结果 -->
      <div class="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {{ scanning ? t('btManage.scanningSites') : t('btManage.scanResultCount', { total: scannedTorrents.length, selected: selectedCount }) }}
        </span>
        <div v-if="!scanning && scannedTorrents.length > 0" class="flex gap-2">
          <button type="button" class="cursor-pointer text-primary hover:underline" @click="toggleSelectAll(true)">{{ t('btManage.selectAll') }}</button>
          <button type="button" class="cursor-pointer text-muted-foreground hover:underline" @click="toggleSelectAll(false)">{{ t('btManage.selectNone') }}</button>
        </div>
      </div>

      <div class="max-h-72 overflow-y-auto rounded-md border">
        <div v-if="scanning && scannedTorrents.length === 0" class="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 class="h-4 w-4 animate-spin" />
          {{ t('btManage.scanningSites') }}
        </div>
        <div v-else-if="!scanning && scannedTorrents.length === 0" class="px-4 py-10 text-center text-sm text-muted-foreground">
          <p>{{ t('btManage.scanEmpty') }}</p>
          <p class="mt-1 text-xs">{{ t('btManage.scanEmptyHint') }}</p>
        </div>
        <div v-else class="divide-y">
          <div v-for="ep in previewEpisodes" :key="ep.episodeKey || '_unknown'" class="p-2.5">
            <label class="mb-1.5 flex w-fit cursor-pointer items-center gap-2 text-xs font-semibold text-muted-foreground">
              <UiCheckbox
                :model-value="previewEpisodeState(ep.torrents) === 'all' ? true : previewEpisodeState(ep.torrents) === 'some' ? 'indeterminate' : false"
                @update:model-value="togglePreviewEpisode(ep.torrents)"
              />
              <span>{{ episodeTitle(ep.episodeKey) }}</span>
              <span class="font-normal">({{ ep.torrents.length }})</span>
            </label>
            <div class="flex flex-col gap-1.5">
              <label
                v-for="item in ep.torrents"
                :key="item.key"
                class="flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 hover:bg-accent/40"
              >
                <UiCheckbox
                  class="mt-0.5"
                  :model-value="selectedKeys.has(item.key)"
                  @update:model-value="toggleTorrentKey(item.key)"
                />
                <div class="min-w-0 flex-1">
                  <div class="text-xs leading-snug break-all">{{ item.title }}</div>
                  <div class="mt-1 flex flex-wrap items-center gap-1">
                    <UiBadge v-for="site in activeSitesOf(item)" :key="site" variant="secondary" class="text-[11px]">
                      {{ SITE_LABELS[site] }}
                    </UiBadge>
                    <span v-if="item.sizeText" class="ml-1 text-[11px] text-muted-foreground">{{ item.sizeText }}</span>
                  </div>
                </div>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2 pt-1">
        <UiButton variant="outline" :disabled="scanning" @click="step = 'config'">
          <ArrowLeft class="h-4 w-4" />
          {{ t('btManage.backToEditAliases') }}
        </UiButton>
        <div class="flex gap-2">
          <UiButton variant="outline" :disabled="scanning" @click="void startScan()">
            <RefreshCw class="h-4 w-4" :class="scanning ? 'animate-spin' : ''" />
            {{ t('btManage.rescan') }}
          </UiButton>
          <UiButton data-probe="bt-confirm-add" :disabled="scanning" @click="confirmAdd">
            <Check class="h-4 w-4" />
            {{ t('btManage.confirmInclude', { count: selectedCount }) }}
          </UiButton>
        </div>
      </div>
    </div>
  </UiDialog>
</template>
