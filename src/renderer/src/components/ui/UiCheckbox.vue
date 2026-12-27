<script setup lang="ts">
import { CheckboxIndicator, CheckboxRoot } from 'reka-ui'
import { Check, Minus } from '@lucide/vue'
import { cn } from '@renderer/lib/utils.ts'

defineProps<{
  id?: string
  class?: string
  disabled?: boolean
}>()

const model = defineModel<boolean | 'indeterminate'>({ default: false })
</script>

<template>
  <CheckboxRoot
    :id="id"
    v-model="model"
    :disabled="disabled"
    @click.stop
    :class="
      cn(
        'peer inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-muted-foreground/40 bg-background shadow-xs transition-colors outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground',
        $props.class
      )
    "
  >
    <CheckboxIndicator class="flex items-center justify-center text-current">
      <Minus v-if="model === 'indeterminate'" class="h-3 w-3 stroke-[2.75]" />
      <Check v-else class="h-3 w-3 stroke-[2.75]" />
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
