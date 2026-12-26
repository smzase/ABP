<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { TooltipProvider } from 'reka-ui'
import TitleBar from '@renderer/components/layout/TitleBar.vue'
import SideBar from '@renderer/components/layout/SideBar.vue'
import UiConfirmDialog from '@renderer/components/ui/UiConfirmDialog.vue'
import { useAppStore } from '@renderer/stores/app.ts'
import { useBtManageStore } from '@renderer/stores/bt-manage.ts'

const app = useAppStore()
const btManage = useBtManageStore()
const currentRoute = useRoute()
const router = useRouter()
watch(() => [app.data.settings.publishMode, currentRoute.meta.anibtOnly], () => {
  if (app.data.settings.publishMode === 'local' && currentRoute.meta.anibtOnly) void router.replace('/publish')
})

/**
 * 窗口级拖放兜底：把文件拖到发布区以外的地方时，Chromium 默认会「导航」到该文件，
 * 整个应用会白屏。这里统一吞掉，真正的投放区自己 stopPropagation。
 */
function swallowDrop(e: DragEvent): void {
  e.preventDefault()
}

/** 屏蔽普通界面区域的浏览器默认右键菜单（保留输入框、编辑器和划词选中时的复制粘贴菜单）。 */
function swallowContextMenu(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  const editable = !!target?.closest('input, textarea, [contenteditable="true"], .cm-editor')
  const hasSelection = (window.getSelection()?.toString().trim().length ?? 0) > 0
  if (!editable && !hasSelection) e.preventDefault()
}

let stopAutoRefresh: (() => void) | null = null

onMounted(() => {
  void app.load().then(() => {
    stopAutoRefresh = btManage.startAutoRefreshLoop()
  }).catch(error => { app.storageError = String(error) })
  window.addEventListener('dragover', swallowDrop)
  window.addEventListener('drop', swallowDrop)
  window.addEventListener('contextmenu', swallowContextMenu)
})

onUnmounted(() => {
  stopAutoRefresh?.()
  window.removeEventListener('dragover', swallowDrop)
  window.removeEventListener('drop', swallowDrop)
  window.removeEventListener('contextmenu', swallowContextMenu)
})
</script>

<template>
  <!--
    TooltipProvider 必须包住整棵树：reka-ui 的 TooltipRoot 找不到它会直接抛
    「Injection `Symbol(TooltipProviderContext)` not found」，被包住的那段 UI 会静默消失
    （模板变量按钮、繁化姬转换按钮、Preview 开关都踩过这个坑）。
  -->
  <TooltipProvider :delay-duration="200">
    <div class="flex h-full flex-col bg-background text-foreground">
      <TitleBar />
      <div v-if="app.storageError" role="alert" class="p-4 text-destructive">{{ app.storageError }}</div>
      <div class="flex min-h-0 flex-1">
        <SideBar v-if="app.loaded" />
        <main class="min-w-0 flex-1 overflow-hidden">
          <router-view v-if="app.loaded" v-slot="{ Component, route }">
            <KeepAlive>
              <component :is="Component" v-if="route.meta.keepAlive" :key="String(route.name)" />
            </KeepAlive>
            <component :is="Component" v-if="!route.meta.keepAlive" />
          </router-view>
        </main>
      </div>
    </div>
    <!-- 全局确认弹窗（替代 window.confirm，见 lib/confirm.ts） -->
    <UiConfirmDialog />
  </TooltipProvider>
</template>
