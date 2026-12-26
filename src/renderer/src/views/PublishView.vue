<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { events } from '../mygo.ts'
import { parseFiles } from '../lib/services.ts'
import { useI18n } from 'vue-i18n'
import { FileUp, UploadCloud } from '@lucide/vue'
import { usePublishStore } from '@renderer/stores/publish.ts'
import UiButton from '@renderer/components/ui/UiButton.vue'
import PublishConfigRow from '@renderer/components/publish/PublishConfigRow.vue'
import PublishFinalRow from '@renderer/components/publish/PublishFinalRow.vue'
import PublishBatchBar from '@renderer/components/publish/PublishBatchBar.vue'

/**
 * 发布向导：
 * ① config：多选/拖拽上传种子 → 自动识别（模板/语言/格式/字幕类型），逐个选择分辨率/格式/字幕类型/字幕语言
 * ② final（右下角「下一步」进入）：标题/集数/语言/展开（版本/标签/简介）/移除
 */
const { t } = useI18n()
const store = usePublishStore()

const dragging = ref(false)
const dropZone = ref<HTMLButtonElement>()
onUnmounted(events.dropped.on(async ({ x, y, files }) => {
  dragging.value = false
  if (store.publishing || !dropZone.value?.contains(document.elementFromPoint(x, y))) return
  for (const meta of await parseFiles(files)) store.addTorrent(meta)
}))

/** 队列为空时投放区占满整页居中；有条目后收成一条窄带，把空间让给列表 */
const empty = computed(() => store.entries.length === 0)

async function pickFiles(): Promise<void> {
  if (store.publishing) return
  const metas = await window.api.pickTorrents()
  for (const meta of metas) store.addTorrent(meta)
}

function onDragOver(e: DragEvent): void {
  e.preventDefault()
  dragging.value = true
}

function onDragLeave(): void {
  dragging.value = false
}

async function onDrop(e: DragEvent): Promise<void> {
  // 阻止冒泡到 App.vue 的窗口级兜底，不然拖放会被统一吞掉
  e.preventDefault()
  e.stopPropagation()
  dragging.value = false
  if (store.publishing || navigator.platform.startsWith('Linux')) return
  const files = Array.from(e.dataTransfer?.files ?? []).filter(file => file.name.toLowerCase().endsWith('.torrent'))
  for (const file of files) {
    try {
      const buffer = await file.arrayBuffer()
      const meta = await window.api.addTorrentBytes(file.name, new Uint8Array(buffer))
      store.addTorrent(meta)
    } catch (err) {
      console.error(`解析失败 ${file.name}:`, err)
    }
  }
}

function goFinal(): void {
  store.fillTitlesFromTemplates()
  store.stage = 'final'
}
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- 内容区 -->
    <div :inert="store.stage === 'config' && store.publishing" class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      <!-- 阶段一：识别与配置 -->
      <template v-if="store.stage === 'config'">
        <!-- 投放区整块可点：点哪儿都能选文件，不用再去找「选择文件」链接 -->
        <button
          ref="dropZone"
          type="button"
          class="flex w-full cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed transition-colors"
          :class="[
            dragging ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50 hover:bg-accent/40',
            empty ? 'min-h-0 flex-1' : 'shrink-0 py-8'
          ]"
          @click="pickFiles"
          @dragover="onDragOver"
          @dragleave="onDragLeave"
          @drop="onDrop"
        >
          <UploadCloud class="text-muted-foreground" :class="empty ? 'h-14 w-14' : 'h-9 w-9'" />
          <div class="text-sm text-muted-foreground">{{ t('publish.dropHere') }}</div>
          <div class="text-xs text-muted-foreground/70">{{ t('publish.multiHint') }}</div>
        </button>

        <div v-if="!empty" class="mt-4 flex flex-col gap-2">
          <PublishConfigRow v-for="entry in store.entries" :key="entry.id" :entry="entry" />
        </div>
      </template>

      <!-- 阶段二：最终修改 -->
      <template v-else>
        <div class="flex flex-col gap-2">
          <PublishFinalRow v-for="entry in store.entries" :key="entry.id" :entry="entry" />
        </div>
        <div v-if="empty" class="py-16 text-center text-sm text-muted-foreground">
          {{ t('publish.emptyQueue') }}
        </div>
      </template>
    </div>

    <!-- 底栏 -->
    <div class="flex shrink-0 items-center justify-between border-t bg-card px-4 py-2.5">
      <div>
        <UiButton v-if="store.stage === 'final'" :disabled="store.publishing" variant="outline" size="sm" @click="store.stage = 'config'">
          {{ t('common.prev') }}
        </UiButton>
      </div>
      <div class="flex items-center gap-3">
        <UiButton v-if="store.stage === 'config' && !empty" :disabled="store.publishing" variant="ghost" size="sm" @click="pickFiles">
          <FileUp class="h-4 w-4" /> {{ t('publish.addMore') }}
        </UiButton>
        <UiButton v-if="store.stage === 'config'" :disabled="store.publishing || !store.canGoFinal" @click="goFinal">
          {{ t('common.next') }}
        </UiButton>
        <PublishBatchBar v-else />
      </div>
    </div>
  </div>
</template>
