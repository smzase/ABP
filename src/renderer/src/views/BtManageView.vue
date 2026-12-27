<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  AlertTriangle,
  Film,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2
} from '@lucide/vue'
import { useAppStore } from '@renderer/stores/app.ts'
import { useBtManageStore } from '@renderer/stores/bt-manage.ts'
import { events } from '@renderer/mygo.ts'
import { confirm } from '@renderer/lib/confirm.ts'
import { BT_MANAGE_SITES, type BtManagedAnime } from '@shared/types.ts'
import { normalizeBtMatchText } from '@shared/bt-manage.ts'
import BtAddAnimeDialog from '@renderer/components/bt-manage/BtAddAnimeDialog.vue'
import BtAnimeDetail from '@renderer/components/bt-manage/BtAnimeDetail.vue'
import CachedCover from '@renderer/components/CachedCover.vue'
import UiBadge from '@renderer/components/ui/UiBadge.vue'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiCard from '@renderer/components/ui/UiCard.vue'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiSelect from '@renderer/components/ui/UiSelect.vue'
import UiSelectItem from '@renderer/components/ui/UiSelectItem.vue'
import UiTooltip from '@renderer/components/ui/UiTooltip.vue'

/**
 * BT发布管理：
 * - 首页按番剧封面网格排列，点击进入单部番剧各集详情页
 * - 支持多站点扫描纳入、手动刷新、自动定时刷新与发布后自动刷新
 * - 支持一键删除所有站点特定种子或单独删除某一个站点
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const app = useAppStore()
const btManage = useBtManageStore()

const addOpen = ref(false)
const editingAnime = ref<BtManagedAnime | null>(null)
const keyword = ref('')
const groupFilter = ref('__all__')

const routeAnimeId = computed(() => {
  if (route.name !== 'bt-manage') return ''
  const raw = route.params.animeId
  return typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw[0] ?? '') : ''
})

watch(routeAnimeId, id => {
  btManage.selectedAnimeId = id || null
}, { immediate: true })

const selectedAnime = computed(() =>
  routeAnimeId.value ? app.data.btManagedAnimes.find(item => item.id === routeAnimeId.value) : undefined
)

watch([() => app.loaded, routeAnimeId, selectedAnime], ([loaded, id, anime]) => {
  if (loaded && route.name === 'bt-manage' && id && !anime) {
    void router.replace({ name: 'bt-manage', params: { animeId: '' } })
  }
})

let leavingDetailId: string | null = null
watch(() => route.fullPath, () => {
  leavingDetailId = null
})

function hasOpenDialog(): boolean {
  return !!document.querySelector('[role="dialog"], [role="alertdialog"]')
}

function openAnime(animeId: string): void {
  btManage.selectedAnimeId = animeId
  void router.push({ name: 'bt-manage', params: { animeId } })
}

function goBackToHome(): void {
  const currentId = routeAnimeId.value
  if (!currentId || leavingDetailId === currentId) return
  leavingDetailId = currentId
  btManage.selectedAnimeId = null
  const backPath = window.history.state?.back
  if (backPath === '/bt-manage') {
    router.back()
  } else {
    void router.push({ name: 'bt-manage', params: { animeId: '' } })
  }
}

function canGoForwardToDetail(): boolean {
  const forwardPath = window.history.state?.forward
  return typeof forwardPath === 'string' && forwardPath.startsWith('/bt-manage/')
}

function goForwardToDetail(): void {
  if (route.name !== 'bt-manage' || routeAnimeId.value || hasOpenDialog() || !canGoForwardToDetail()) return
  router.forward()
}

function onMouseNavDown(e: MouseEvent): void {
  if (route.name !== 'bt-manage' || hasOpenDialog()) return
  if (e.button === 3 && selectedAnime.value) {
    e.preventDefault()
  } else if (e.button === 4 && !selectedAnime.value && canGoForwardToDetail()) {
    e.preventDefault()
  }
}

function onMouseNavUp(e: MouseEvent): void {
  if (route.name !== 'bt-manage' || hasOpenDialog()) return
  if (e.button === 3 && selectedAnime.value) {
    e.preventDefault()
    goBackToHome()
  } else if (e.button === 4 && !selectedAnime.value && canGoForwardToDetail()) {
    e.preventDefault()
    goForwardToDetail()
  }
}

function onKeyNav(e: KeyboardEvent): void {
  if (route.name !== 'bt-manage' || hasOpenDialog()) return
  const editable = !!(e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')
  const altNav = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !editable
  if ((e.key === 'BrowserBack' || (altNav && e.key === 'ArrowLeft')) && selectedAnime.value) {
    e.preventDefault()
    goBackToHome()
  } else if ((e.key === 'BrowserForward' || (altNav && e.key === 'ArrowRight')) && !selectedAnime.value && canGoForwardToDetail()) {
    e.preventDefault()
    goForwardToDetail()
  }
}

let offNavHistory: (() => void) | null = null
onMounted(() => {
  window.addEventListener('mousedown', onMouseNavDown, true)
  window.addEventListener('mouseup', onMouseNavUp, true)
  window.addEventListener('keydown', onKeyNav)
  offNavHistory = events.navHistory.on(dir => {
    if (route.name !== 'bt-manage' || hasOpenDialog()) return
    if (dir === 'back' && selectedAnime.value) goBackToHome()
    else if (dir === 'forward' && !selectedAnime.value) goForwardToDetail()
  })
})

onUnmounted(() => {
  window.removeEventListener('mousedown', onMouseNavDown, true)
  window.removeEventListener('mouseup', onMouseNavUp, true)
  window.removeEventListener('keydown', onKeyNav)
  offNavHistory?.()
  offNavHistory = null
})

const filteredAnimes = computed(() => {
  const q = normalizeBtMatchText(keyword.value)
  return app.data.btManagedAnimes.filter(anime => {
    if (groupFilter.value !== '__all__' && anime.groupId !== groupFilter.value) return false
    if (q) {
      const hay = normalizeBtMatchText([anime.title, ...anime.aliases].join(' '))
      if (!hay.includes(q)) return false
    }
    return true
  })
})

function groupName(groupId: string): string {
  return app.data.groups.find(item => item.id === groupId)?.name ?? ''
}

function animeStats(anime: BtManagedAnime): { activeTorrents: number; episodes: number; activeSites: number } {
  const episodes = new Set<string>()
  const sites = new Set<string>()
  let activeTorrents = 0
  for (const item of anime.torrents) {
    let hasActive = false
    for (const site of BT_MANAGE_SITES) {
      if (item.sites[site]?.status === 'active') {
        hasActive = true
        sites.add(site)
      }
    }
    if (hasActive) {
      activeTorrents++
      if (item.episodeKey) episodes.add(item.episodeKey)
    }
  }
  return { activeTorrents, episodes: episodes.size, activeSites: sites.size }
}

function errorSummary(anime: BtManagedAnime): string {
  return Object.values(anime.siteErrors).filter(Boolean).join('；')
}

function relativeTime(ts: number | null): string {
  if (!ts) return t('btManage.neverSynced')
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  if (diffMin < 1) return t('btManage.justNow')
  if (diffMin < 60) return t('btManage.minutesAgo', { count: diffMin })
  const hours = Math.floor(diffMin / 60)
  if (hours < 24) return t('btManage.hoursAgo', { count: hours })
  return new Date(ts).toLocaleDateString()
}

function openAdd(): void {
  editingAnime.value = null
  addOpen.value = true
}

function openEdit(anime: BtManagedAnime): void {
  editingAnime.value = anime
  addOpen.value = true
}

async function removeAnime(anime: BtManagedAnime): Promise<void> {
  const ok = await confirm({
    title: t('btManage.removeAnimeConfirmTitle'),
    description: t('btManage.removeAnimeConfirmDesc', { title: anime.title }),
    destructive: true
  })
  if (ok) btManage.removeAnime(anime.id)
}

function onDialogSaved(animeId: string): void {
  if (!editingAnime.value) openAnime(animeId)
}

const autoRefreshLabel = computed(() => {
  const minutes = app.data.settings.btManageAutoRefreshMinutes
  if (!minutes || minutes <= 0) return t('btManage.autoRefreshOff')
  if (minutes % 60 === 0) return t('btManage.autoRefreshHours', { count: minutes / 60 })
  return t('btManage.autoRefreshMinutes', { count: minutes })
})
</script>

<template>
  <BtAnimeDetail
    v-if="selectedAnime"
    :anime-id="selectedAnime.id"
    @back="goBackToHome"
  />

  <div v-else class="flex h-full flex-col" data-probe="bt-manage-home">
    <!-- 顶栏 -->
    <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
      <div class="flex items-center gap-2">
        <h2 class="text-lg font-semibold">{{ t('nav.btManage') }}</h2>
        <UiBadge variant="secondary">{{ app.data.btManagedAnimes.length }}</UiBadge>
        <span class="hidden text-xs text-muted-foreground sm:inline">{{ autoRefreshLabel }}</span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div v-if="app.data.btManagedAnimes.length > 0" class="relative w-44">
          <Search class="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <UiInput v-model="keyword" class="h-8 pl-8 text-xs" :placeholder="t('btManage.filterAnimePlaceholder')" />
        </div>
        <UiSelect v-if="app.data.groups.length > 1" v-model="groupFilter" class="h-8 w-36 text-xs">
          <UiSelectItem value="__all__">{{ t('common.all') }}</UiSelectItem>
          <UiSelectItem v-for="g in app.data.groups" :key="g.id" :value="g.id">{{ g.name }}</UiSelectItem>
        </UiSelect>
        <UiButton
          v-if="app.data.btManagedAnimes.length > 0"
          variant="outline"
          size="sm"
          data-probe="bt-refresh-all"
          :disabled="btManage.refreshingAll"
          @click="void btManage.refreshAll({ interactive: true })"
        >
          <RefreshCw class="h-4 w-4" :class="btManage.refreshingAll ? 'animate-spin' : ''" />
          {{ btManage.refreshingAll ? t('btManage.refreshing') : t('btManage.refreshAll') }}
        </UiButton>
        <UiButton size="sm" data-probe="bt-add-anime" @click="openAdd">
          <Plus class="h-4 w-4" />
          {{ t('btManage.addAnime') }}
        </UiButton>
      </div>
    </div>

    <!-- 封面网格 -->
    <div class="min-h-0 flex-1 overflow-y-auto p-4">
      <div v-if="app.data.btManagedAnimes.length === 0" class="flex h-full min-h-72 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-8 text-center">
        <Film class="h-10 w-10 text-muted-foreground/50" />
        <div class="text-sm font-medium">{{ t('btManage.emptyTitle') }}</div>
        <UiButton size="sm" @click="openAdd">
          <Plus class="h-4 w-4" />
          {{ t('btManage.addAnime') }}
        </UiButton>
      </div>

      <div v-else-if="filteredAnimes.length === 0" class="py-16 text-center text-sm text-muted-foreground">
        {{ t('common.empty') }}
      </div>

      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3.5">
        <UiCard
          v-for="anime in filteredAnimes"
          :key="anime.id"
          class="group flex cursor-pointer select-none flex-col overflow-hidden transition-all hover:border-primary/50 hover:shadow-md"
          :data-bt-anime-id="anime.id"
          @click="openAnime(anime.id)"
        >
          <!-- 番剧封面 -->
          <div class="relative aspect-[3/4] w-full overflow-hidden bg-muted/40">
            <CachedCover
              :src="anime.coverUrl"
              :alt="anime.title"
              :fallback-text="anime.title"
              img-class="transition-transform duration-300 group-hover:scale-105"
              icon-class="h-9 w-9"
            />

            <!-- 左上角站点错误提醒 -->
            <UiTooltip v-if="errorSummary(anime)" :content="errorSummary(anime)">
              <span class="absolute left-2 top-2 flex h-5.5 w-5.5 items-center justify-center rounded-full bg-amber-500/90 text-white shadow">
                <AlertTriangle class="h-3.5 w-3.5" />
              </span>
            </UiTooltip>

            <!-- 右上角集数与种子数 -->
            <span class="absolute right-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
              {{ t('btManage.cardCount', { ep: animeStats(anime).episodes, count: animeStats(anime).activeTorrents }) }}
            </span>

            <!-- 刷新遮罩 -->
            <div v-if="btManage.isRefreshing(anime.id)" class="absolute inset-0 flex items-center justify-center bg-black/45 text-white">
              <Loader2 class="h-6 w-6 animate-spin" />
            </div>

            <!-- 悬浮快捷操作 -->
            <div class="absolute inset-x-2 bottom-2 flex justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <UiTooltip :content="t('btManage.refresh')">
                <button
                  type="button"
                  class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/70 text-white hover:bg-black/90"
                  :disabled="btManage.isRefreshing(anime.id)"
                  @click.stop="void btManage.refreshAnime(anime.id, { interactive: true })"
                >
                  <RefreshCw class="h-3.5 w-3.5" />
                </button>
              </UiTooltip>
              <UiTooltip :content="t('common.edit')">
                <button
                  type="button"
                  class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/70 text-white hover:bg-black/90"
                  @click.stop="openEdit(anime)"
                >
                  <Pencil class="h-3.5 w-3.5" />
                </button>
              </UiTooltip>
              <UiTooltip :content="t('btManage.removeAnime')">
                <button
                  type="button"
                  class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/70 text-white hover:bg-destructive"
                  @click.stop="void removeAnime(anime)"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </UiTooltip>
            </div>
          </div>

          <!-- 卡片底部信息 -->
          <div class="flex flex-1 flex-col gap-1 p-2.5">
            <div class="line-clamp-2 text-[13px] font-medium leading-snug" :title="anime.title">
              {{ anime.title }}
            </div>
            <div class="mt-auto flex items-center justify-between gap-1 pt-0.5 text-[11px] text-muted-foreground">
              <span class="truncate">{{ groupName(anime.groupId) || '—' }}</span>
              <span class="shrink-0">{{ t('btManage.siteCount', { count: animeStats(anime).activeSites }) }}</span>
            </div>
            <div class="text-[11px] text-muted-foreground/80">
              {{ relativeTime(anime.lastSyncedAt) }}
            </div>
          </div>
        </UiCard>
      </div>
    </div>

    <BtAddAnimeDialog v-model:open="addOpen" :editing="editingAnime" @saved="onDialogSaved" />
  </div>
</template>
