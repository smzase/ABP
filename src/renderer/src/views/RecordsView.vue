<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertTriangle, ArrowLeft, ImagePlus, Loader2, Pencil, Sparkles, Trash2 } from '@lucide/vue'
import { useAppStore } from '@renderer/stores/app.ts'
import { usePublishStore } from '@renderer/stores/publish.ts'
import CachedCover from '@renderer/components/CachedCover.vue'
import UiBadge from '@renderer/components/ui/UiBadge.vue'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiCard from '@renderer/components/ui/UiCard.vue'
import UiDialog from '@renderer/components/ui/UiDialog.vue'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiLabel from '@renderer/components/ui/UiLabel.vue'
import UiTooltip from '@renderer/components/ui/UiTooltip.vue'
import RecordRow from '@renderer/components/records/RecordRow.vue'
import { confirm } from '@renderer/lib/confirm.ts'
import { resolveCoverSource } from '@renderer/lib/covers.ts'
import { cn } from '@renderer/lib/utils.ts'
import type { LocalPublishResult, PublishRecord, PublishSite } from '@shared/types.ts'
import { SITE_LABELS } from '@shared/sites.ts'
import { toPlain } from '@shared/plain.ts'

/**
 * 发布记录：
 * - 按番剧：与 BT 发布管理一致的封面网格视图，点击进入单部番剧记录列表（封面可选留空，缓存至本地 covers/ 目录）
 * - 列表：按发布时间倒序展示并懒加载（每批 20 条）
 */
const { t } = useI18n()
const app = useAppStore()
const publish = usePublishStore()

const viewMode = ref<'anime' | 'list'>('anime')
const selectedAnimeKey = ref<string | null>(null)

// ---------- 列表模式懒加载 ----------
const PAGE = 20
const visibleCount = ref(PAGE)
const sentinel = ref<HTMLElement | null>(null)

const sortedRecords = computed(() =>
  app.data.records
    .filter((record) => record.mode === app.data.settings.publishMode)
    .sort((a, b) => b.publishedAt - a.publishedAt)
)
const visibleRecords = computed(() => sortedRecords.value.slice(0, visibleCount.value))

interface RecordAnimeGroup {
  key: string
  title: string
  bgmId: number | null
  coverUrl: string
  groupName: string
  latestAt: number
  episodeCount: number
  failedCount: number
  records: PublishRecord[]
}

function recordGroupKey(record: PublishRecord): string {
  return record.bgmId != null ? `bgm:${record.bgmId}` : `name:${record.animeName || record.title}`
}

const animeGroups = computed<RecordAnimeGroup[]>(() => {
  const map = new Map<string, PublishRecord[]>()
  for (const record of sortedRecords.value) {
    const key = recordGroupKey(record)
    const list = map.get(key)
    if (list) list.push(record)
    else map.set(key, [record])
  }
  const result: RecordAnimeGroup[] = []
  for (const [key, records] of map.entries()) {
    const latest = records[0]
    const title = records.find((r) => r.animeName)?.animeName || latest.title
    const bgmId = records.find((r) => r.bgmId != null)?.bgmId ?? null
    const coverUrl = records.find((r) => r.coverUrl?.trim())?.coverUrl?.trim() ?? ''
    const episodes = new Set(records.map((r) => r.episodeKey).filter(Boolean))
    const failedCount = records.filter((r) => r.status === 'failed').length
    result.push({
      key,
      title,
      bgmId,
      coverUrl,
      groupName: latest.groupName,
      latestAt: latest.publishedAt,
      episodeCount: episodes.size,
      failedCount,
      records
    })
  }
  return result
})

const selectedAnimeGroup = computed(() =>
  selectedAnimeKey.value ? animeGroups.value.find((item) => item.key === selectedAnimeKey.value) ?? null : null
)

watch(() => app.data.settings.publishMode, () => {
  visibleCount.value = PAGE
  selectedAnimeKey.value = null
})

watch(viewMode, (mode) => {
  if (mode === 'list') selectedAnimeKey.value = null
})

watch(selectedAnimeGroup, (group) => {
  if (selectedAnimeKey.value && !group) selectedAnimeKey.value = null
})

watch(sentinel, (element, _, cleanup) => {
  if (!element) return
  const observer = new IntersectionObserver((entries) => {
    if (element === sentinel.value && entries[0]?.isIntersecting) visibleCount.value += PAGE
  })
  observer.observe(element)
  cleanup(() => observer.disconnect())
})

function formatCardTime(ts: number): string {
  return new Date(ts).toLocaleString()
}

function cardCountText(group: RecordAnimeGroup): string {
  if (group.episodeCount > 0) {
    return t('records.cardEpCount', { ep: group.episodeCount, count: group.records.length })
  }
  return t('records.cardCount', { count: group.records.length })
}

// ---------- 封面编辑弹窗 ----------
const coverDialogOpen = ref(false)
const coverTargetKey = ref<string | null>(null)
const coverTargetTitle = ref('')
const coverTargetBgmId = ref<number | null>(null)
const coverDraft = ref('')
const fetchingCover = ref(false)
const coverError = ref('')

function openCoverDialog(group: RecordAnimeGroup): void {
  coverTargetKey.value = group.key
  coverTargetTitle.value = group.title
  coverTargetBgmId.value = group.bgmId
  coverDraft.value = group.coverUrl
  coverError.value = ''
  coverDialogOpen.value = true
}

async function pickLocalCover(): Promise<void> {
  coverError.value = ''
  try {
    const refUrl = await window.api.pickCover()
    if (refUrl) coverDraft.value = refUrl
  } catch (error) {
    coverError.value = String(error)
  }
}

async function fetchBgmCover(): Promise<void> {
  if (!coverTargetBgmId.value || fetchingCover.value) return
  fetchingCover.value = true
  coverError.value = ''
  try {
    const res = await window.api.anibtBgmDetails(coverTargetBgmId.value)
    if (res.ok && res.data?.image) {
      coverDraft.value = res.data.image
    } else if (!res.ok && res.error) {
      coverError.value = res.error
    }
  } catch (error) {
    coverError.value = String(error)
  } finally {
    fetchingCover.value = false
  }
}

function saveCover(): void {
  if (!coverTargetKey.value) return
  const nextCover = coverDraft.value.trim()
  for (const record of app.data.records) {
    if (recordGroupKey(record) === coverTargetKey.value) {
      record.coverUrl = nextCover
    }
  }
  if (nextCover) void resolveCoverSource(nextCover)
  coverDialogOpen.value = false
}

// ---------- 删除与重试 ----------
const deletingId = ref<string | null>(null)

function groupOf(record: PublishRecord) {
  return app.data.groups.find((g) => g.id === record.groupId)
}

function canDelete(record: PublishRecord): boolean {
  const g = groupOf(record)
  const account = g?.sites.anibt
  return !!account?.apiKey && account.scopes.includes('releases:delete') && !!record.releaseId && record.status === 'ok'
}

async function deleteRecord(record: PublishRecord): Promise<void> {
  const g = groupOf(record)
  const apiKey = g?.sites.anibt.apiKey
  if (!apiKey) return
  if (!(await confirm({ title: t('records.deleteRelease'), description: t('records.deleteConfirm'), destructive: true })))
    return
  deletingId.value = record.id
  try {
    const res = await window.api.anibtDeleteRelease(apiKey, record.releaseId)
    if (!res.ok) {
      record.message = res.error
      return
    }
    if (res.state === 'completed') {
      record.status = 'deleted'
      return
    }
    // 202：轮询删除状态直到 completed / failed
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      const st = await window.api.anibtDeletionStatus(apiKey, record.releaseId)
      if (st.ok && st.state === 'completed') {
        record.status = 'deleted'
        return
      }
      if (st.ok && st.state === 'failed') {
        record.message = t('records.deleteFailed')
        return
      }
    }
    record.message = t('records.deleteStatusPending')
  } finally {
    deletingId.value = null
  }
}

async function requestRetry(record: PublishRecord, sites: PublishSite[]): Promise<LocalPublishResult> {
  try {
    const data = toPlain(app.data)
    const group = data.groups.find((item) => item.id === record.groupId)
    await window.api.saveStore(data)
    return await window.api.localPublish(
      toPlain({
        recordId: record.id,
        torrentFileName: record.torrentFileName,
        groupId: record.groupId,
        sites,
        title: record.title,
        episodeKey: record.episodeKey,
        resolution: record.resolution,
        format: record.format,
        subtitle: record.subtitle,
        language: [...record.languages],
        version: record.version,
        descriptionMd: record.descriptionMd,
        bgmId: record.bgmId,
        mikanBangumiId: record.mikanBangumiId,
        nyaaCategory: record.nyaaCategory,
        nyaaInformation: record.nyaaInformation,
        nyaaHidden: record.nyaaHidden,
        nyaaRemake: record.nyaaRemake
      }),
      group
    )
  } catch (error) {
    return { ok: false, sites: [], error: String(error) }
  }
}

async function retrySites(record: PublishRecord, sites: PublishSite[]): Promise<void> {
  if (publish.busy || record.mode !== 'local') return
  const requested = record.siteResults.filter((item) => !item.ok && sites.includes(item.site)).map((item) => item.site)
  if (!requested.length) return
  publish.retryingId = record.id
  try {
    const response = await requestRetry(record, requested)
    record.siteResults = record.siteResults.map((item) => {
      if (item.ok || !requested.includes(item.site)) return item
      return (
        response.sites.find((next) => next.site === item.site) ?? {
          site: item.site,
          ok: false,
          error: response.error || t('publish.failed')
        }
      )
    })
    const failed = record.siteResults.filter((item) => !item.ok)
    record.status = failed.length ? 'failed' : 'ok'
    record.message = failed.length
      ? failed.map((item) => `${SITE_LABELS[item.site]}: ${item.error ?? t('publish.failed')}`).join('；')
      : undefined
    if (failed.length === 0) await window.api.removeLocalArchive(record.id)
  } catch (error) {
    record.message = String(error)
  } finally {
    publish.retryingId = null
  }
}
</script>

<template>
  <!-- 单部番剧发布记录详情 -->
  <div v-if="viewMode === 'anime' && selectedAnimeGroup" class="flex h-full flex-col" data-probe="records-anime-detail">
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5">
      <div class="flex min-w-0 items-center gap-3">
        <UiButton variant="ghost" size="sm" @click="selectedAnimeKey = null">
          <ArrowLeft class="h-4 w-4" />
          {{ t('common.back') }}
        </UiButton>
        <div class="flex h-11 w-8 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/40">
          <CachedCover :src="selectedAnimeGroup.coverUrl" :alt="selectedAnimeGroup.title" icon-class="h-4 w-4" />
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="truncate text-base font-semibold">{{ selectedAnimeGroup.title }}</h2>
            <UiBadge v-if="selectedAnimeGroup.groupName" variant="secondary" class="shrink-0">
              {{ selectedAnimeGroup.groupName }}
            </UiBadge>
            <UiBadge variant="secondary" class="shrink-0">
              {{ selectedAnimeGroup.records.length }}
            </UiBadge>
          </div>
          <div class="truncate text-xs text-muted-foreground">
            {{ cardCountText(selectedAnimeGroup) }} · {{ formatCardTime(selectedAnimeGroup.latestAt) }}
          </div>
        </div>
      </div>

      <UiButton variant="outline" size="sm" @click="openCoverDialog(selectedAnimeGroup)">
        <Pencil class="h-3.5 w-3.5" />
        {{ t('records.editCover') }}
      </UiButton>
    </div>

    <div :key="app.data.settings.publishMode" class="min-h-0 flex-1 overflow-y-auto p-4" data-probe="records-list">
      <div class="flex flex-col gap-1.5">
        <RecordRow
          v-for="r in selectedAnimeGroup.records"
          :key="r.id"
          :record="r"
          :can-delete="canDelete(r)"
          :deleting="deletingId === r.id"
          :retrying="publish.retryingId === r.id"
          :retry-disabled="publish.busy"
          @delete="deleteRecord"
          @retry="retrySites"
        />
      </div>
    </div>
  </div>

  <!-- 发布记录首页：按番剧封面网格 / 列表 -->
  <div v-else class="flex h-full flex-col">
    <div class="flex shrink-0 items-center justify-between border-b px-4 py-2.5">
      <div class="flex items-center gap-2">
        <h2 class="text-lg font-semibold">{{ t('nav.records') }}</h2>
        <UiBadge variant="secondary">
          {{ viewMode === 'anime' ? animeGroups.length : sortedRecords.length }}
        </UiBadge>
      </div>
      <div class="flex items-center gap-1 rounded-lg bg-secondary p-1">
        <button
          type="button"
          data-records-view="anime"
          class="cursor-pointer rounded-md px-3 py-1.5 text-sm transition-colors"
          :class="cn(viewMode === 'anime' ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground')"
          @click="viewMode = 'anime'"
        >
          {{ t('records.byAnime') }}
        </button>
        <button
          type="button"
          data-records-view="list"
          class="cursor-pointer rounded-md px-3 py-1.5 text-sm transition-colors"
          :class="cn(viewMode === 'list' ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground')"
          @click="viewMode = 'list'"
        >
          {{ t('records.byList') }}
        </button>
      </div>
    </div>

    <div :key="app.data.settings.publishMode" class="min-h-0 flex-1 overflow-y-auto p-4" data-probe="records-list">
      <div v-if="sortedRecords.length === 0" class="py-16 text-center text-sm text-muted-foreground">
        {{ t('common.empty') }}
      </div>

      <!-- 按番剧：同 BT 发布管理的封面网格卡片 -->
      <div
        v-else-if="viewMode === 'anime'"
        class="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3.5"
      >
        <UiCard
          v-for="group in animeGroups"
          :key="group.key"
          class="group flex cursor-pointer select-none flex-col overflow-hidden transition-all hover:border-primary/50 hover:shadow-md"
          :data-record-anime="group.key"
          @click="selectedAnimeKey = group.key"
        >
          <div class="relative aspect-[3/4] w-full overflow-hidden bg-muted/40">
            <CachedCover
              :src="group.coverUrl"
              :alt="group.title"
              :fallback-text="group.title"
              img-class="transition-transform duration-300 group-hover:scale-105"
              icon-class="h-9 w-9"
            />

            <UiTooltip v-if="group.failedCount > 0" :content="t('records.failedHint', { count: group.failedCount })">
              <span class="absolute left-2 top-2 flex h-5.5 w-5.5 items-center justify-center rounded-full bg-amber-500/90 text-white shadow">
                <AlertTriangle class="h-3.5 w-3.5" />
              </span>
            </UiTooltip>

            <span class="absolute right-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
              {{ cardCountText(group) }}
            </span>

            <div class="absolute inset-x-2 bottom-2 flex justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <UiTooltip :content="t('records.editCover')">
                <button
                  type="button"
                  class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/70 text-white hover:bg-black/90"
                  @click.stop="openCoverDialog(group)"
                >
                  <Pencil class="h-3.5 w-3.5" />
                </button>
              </UiTooltip>
            </div>
          </div>

          <div class="flex flex-1 flex-col gap-1 p-2.5">
            <div class="line-clamp-2 text-[13px] font-medium leading-snug" :title="group.title">
              {{ group.title }}
            </div>
            <div class="mt-auto truncate pt-0.5 text-[11px] text-muted-foreground">
              {{ group.groupName || '—' }}
            </div>
            <div class="text-[11px] text-muted-foreground/80">
              {{ formatCardTime(group.latestAt) }}
            </div>
          </div>
        </UiCard>
      </div>

      <!-- 列表 -->
      <template v-else>
        <div class="flex flex-col gap-1.5">
          <RecordRow
            v-for="r in visibleRecords"
            :key="r.id"
            :record="r"
            :can-delete="canDelete(r)"
            :deleting="deletingId === r.id"
            :retrying="publish.retryingId === r.id"
            :retry-disabled="publish.busy"
            @delete="deleteRecord"
            @retry="retrySites"
          />
        </div>

        <!-- 懒加载哨兵 -->
        <div
          v-if="visibleCount < sortedRecords.length"
          :key="visibleCount"
          ref="sentinel"
          class="py-4 text-center text-xs text-muted-foreground"
        >
          {{ t('records.loadMore') }}（{{ visibleCount }}/{{ sortedRecords.length }}）
        </div>
      </template>
    </div>
  </div>

  <!-- 封面设置弹窗（首页与详情共用一份） -->
  <UiDialog v-model:open="coverDialogOpen" :title="t('records.editCover')" :description="coverTargetTitle" class="max-w-lg">
    <div class="flex flex-col gap-4">
      <div class="flex gap-4">
        <div class="flex h-36 w-24 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40">
          <CachedCover :src="coverDraft" :alt="coverTargetTitle" icon-class="h-6 w-6" />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-2.5">
          <div class="flex flex-col gap-1.5">
            <UiLabel>{{ t('btManage.coverUrl') }}（{{ t('common.optional') }}）</UiLabel>
            <UiInput v-model="coverDraft" :placeholder="t('records.coverUrlHint')" />
          </div>
          <div class="flex flex-wrap gap-1.5">
            <UiButton variant="outline" size="sm" @click="void pickLocalCover()">
              <ImagePlus class="h-3.5 w-3.5" />
              {{ t('records.pickLocalCover') }}
            </UiButton>
            <UiButton
              v-if="coverTargetBgmId"
              variant="outline"
              size="sm"
              :disabled="fetchingCover"
              @click="void fetchBgmCover()"
            >
              <Loader2 v-if="fetchingCover" class="h-3.5 w-3.5 animate-spin" />
              <Sparkles v-else class="h-3.5 w-3.5" />
              {{ t('records.fetchBgmCover') }}
            </UiButton>
            <UiButton
              v-if="coverDraft.trim()"
              variant="ghost"
              size="sm"
              class="text-destructive hover:bg-destructive/10 hover:text-destructive"
              @click="coverDraft = ''"
            >
              <Trash2 class="h-3.5 w-3.5" />
              {{ t('records.clearCover') }}
            </UiButton>
          </div>
          <p v-if="coverError" class="text-xs text-destructive">{{ coverError }}</p>
        </div>
      </div>
      <div class="flex justify-end gap-2">
        <UiButton variant="outline" size="sm" @click="coverDialogOpen = false">{{ t('common.cancel') }}</UiButton>
        <UiButton size="sm" @click="saveCover">{{ t('common.save') }}</UiButton>
      </div>
    </div>
  </UiDialog>
</template>
