<script setup lang="ts">
import { Film } from '@lucide/vue'
import { useCoverSrc } from '@renderer/lib/covers.ts'
import { cn } from '@renderer/lib/utils.ts'

const props = defineProps<{
  src?: string | null
  alt?: string
  imgClass?: string
  placeholderClass?: string
  iconClass?: string
  fallbackText?: string
}>()

const resolved = useCoverSrc(() => props.src)
</script>

<template>
  <img
    v-if="resolved"
    :src="resolved"
    :alt="alt ?? ''"
    draggable="false"
    :class="cn('h-full w-full select-none object-cover [-webkit-user-drag:none]', imgClass)"
    @dragstart.prevent
  />
  <div
    v-else
    :class="
      cn(
        'flex h-full w-full flex-col items-center justify-center gap-1.5 text-center text-muted-foreground/60',
        placeholderClass
      )
    "
  >
    <Film :class="cn('h-8 w-8', iconClass)" />
    <span v-if="fallbackText" class="line-clamp-3 px-3 text-xs">{{ fallbackText }}</span>
  </div>
</template>
