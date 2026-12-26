<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertCircle, ArrowRight, Check, Info, Plus, ShieldCheck, Trash2, X } from '@lucide/vue'
import {
  SUBTITLE_TYPES,
  type LanguageCode,
  type SubtitleDetectRule,
  type SubtitleType
} from '@shared/types.ts'
import { DEFAULT_LANGUAGES, SUBTITLE_TYPE_I18N_KEY, sortLanguages } from '@shared/constants.ts'
import { isBoundaryProtectedWord } from '@shared/subtitle-detect.ts'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiDialog from '@renderer/components/ui/UiDialog.vue'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiLabel from '@renderer/components/ui/UiLabel.vue'
import { cn } from '@renderer/lib/utils.ts'

const props = defineProps<{
  editingRule: SubtitleDetectRule | null
  existingRules: SubtitleDetectRule[]
  initialWord?: string
  initialType?: SubtitleType | null
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  save: [payload: { word: string; langs: LanguageCode[]; type: SubtitleType | null }]
  delete: [rule: SubtitleDetectRule]
  editExisting: [rule: SubtitleDetectRule]
}>()

const { t } = useI18n()

const word = ref('')
const langs = ref<LanguageCode[]>([])
const type = ref<SubtitleType | null>(null)
const customLang = ref('')

function syncDraft(): void {
  if (props.editingRule) {
    word.value = props.editingRule.word
    langs.value = sortLanguages(props.editingRule.langs)
    type.value = props.editingRule.type
  } else {
    word.value = props.initialWord?.trim() ?? ''
    langs.value = []
    type.value = props.initialType ?? null
  }
  customLang.value = ''
}

watch(
  [open, () => props.editingRule, () => props.initialWord, () => props.initialType],
  ([isOpen]) => {
    if (isOpen) syncDraft()
  },
  { immediate: true }
)

const trimmedWord = computed(() => word.value.trim())

const duplicateRule = computed(() => {
  const key = trimmedWord.value.toLocaleUpperCase()
  if (!key) return null
  return (
    props.existingRules.find(
      (rule) => rule !== props.editingRule && rule.word.trim().toLocaleUpperCase() === key
    ) ?? null
  )
})

const boundaryProtected = computed(
  () => trimmedWord.value.length > 0 && isBoundaryProtectedWord(trimmedWord.value)
)

const sortedLangs = computed(() => sortLanguages(langs.value))
const extraLangs = computed(() => sortedLangs.value.filter((code) => !DEFAULT_LANGUAGES.includes(code)))

const hasMapping = computed(() => langs.value.length > 0 || type.value !== null)
const canSave = computed(() => trimmedWord.value.length > 0 && !duplicateRule.value && hasMapping.value)

function toggleLang(code: LanguageCode): void {
  if (langs.value.includes(code)) {
    langs.value = langs.value.filter((item) => item !== code)
  } else {
    langs.value = sortLanguages([...langs.value, code])
  }
}

function addCustomLang(): void {
  const code = customLang.value.trim().toUpperCase()
  if (!code) return
  if (!langs.value.includes(code)) {
    langs.value = sortLanguages([...langs.value, code])
  }
  customLang.value = ''
}

function submit(): void {
  if (!canSave.value) return
  emit('save', {
    word: trimmedWord.value,
    langs: sortLanguages(langs.value),
    type: type.value
  })
  open.value = false
}

function handleDelete(): void {
  if (!props.editingRule) return
  emit('delete', props.editingRule)
  open.value = false
}

const TYPE_DOT_CLASS: Record<SubtitleType, string> = {
  EXTERNAL: 'bg-emerald-500',
  EMBEDDED: 'bg-sky-500',
  INTERNAL: 'bg-amber-500',
  NONE: 'bg-muted-foreground/60'
}

const TYPE_BADGE_CLASS: Record<SubtitleType, string> = {
  EXTERNAL: 'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
  EMBEDDED: 'border-sky-500/25 bg-sky-500/12 text-sky-700 dark:text-sky-400',
  INTERNAL: 'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-400',
  NONE: 'border-border bg-muted text-muted-foreground'
}
</script>

<template>
  <UiDialog
    v-model:open="open"
    :title="editingRule ? t('settings.editRule') : t('settings.addRule')"
    :description="t('settings.ruleDialogDesc')"
    class="max-w-xl"
  >
    <div class="flex flex-col gap-5" data-probe="subtitle-rule-dialog">
      <!-- 1. 关键词 -->
      <div class="flex flex-col gap-1.5">
        <UiLabel>{{ t('settings.ruleKeywordLabel') }}</UiLabel>
        <UiInput
          v-model="word"
          class="font-mono"
          data-probe="subtitle-rule-word-input"
          :placeholder="t('settings.ruleKeywordPlaceholder')"
          @keydown.enter.prevent="submit"
        />
        <div
          v-if="duplicateRule"
          class="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-xs text-destructive"
        >
          <span class="flex items-center gap-1.5">
            <AlertCircle class="h-3.5 w-3.5 shrink-0" />
            {{ t('settings.ruleDuplicateError', { word: duplicateRule.word }) }}
          </span>
          <button
            v-if="!editingRule"
            type="button"
            class="shrink-0 cursor-pointer font-medium underline underline-offset-2 hover:opacity-80"
            @click="emit('editExisting', duplicateRule)"
          >
            {{ t('settings.ruleEditExisting') }}
          </button>
        </div>
        <p
          v-else-if="boundaryProtected"
          class="flex items-start gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheck class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          <span>{{ t('settings.ruleBoundaryHint') }}</span>
        </p>
        <p v-else class="text-xs text-muted-foreground">
          {{ t('settings.ruleKeywordHint') }}
        </p>
      </div>

      <!-- 2. 字幕类型 -->
      <div class="flex flex-col gap-2">
        <UiLabel>{{ t('settings.ruleTypeLabel') }}</UiLabel>
        <div class="flex flex-wrap gap-1.5">
          <button
            type="button"
            class="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
            :class="
              cn(
                type === null
                  ? 'border-primary bg-primary/12 text-primary'
                  : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
              )
            "
            @click="type = null"
          >
            {{ t('settings.ruleTypeNoneSelected') }}
          </button>
          <button
            v-for="st in SUBTITLE_TYPES"
            :key="st"
            type="button"
            class="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
            :class="
              cn(
                type === st
                  ? 'border-primary bg-primary/12 text-primary'
                  : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
              )
            "
            @click="type = st"
          >
            <span class="h-2 w-2 rounded-full" :class="TYPE_DOT_CLASS[st]" />
            {{ t(SUBTITLE_TYPE_I18N_KEY[st]) }}
          </button>
        </div>
      </div>

      <!-- 3. 字幕语言 -->
      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <UiLabel>{{ t('settings.ruleLangsLabel') }}</UiLabel>
          <button
            v-if="langs.length > 0"
            type="button"
            class="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
            @click="langs = []"
          >
            {{ t('settings.ruleClearLangs') }}
          </button>
        </div>
        <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <button
            v-for="code in DEFAULT_LANGUAGES"
            :key="code"
            type="button"
            class="flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-2 text-xs transition-colors"
            :class="
              cn(
                langs.includes(code)
                  ? 'border-primary bg-primary/12 text-primary'
                  : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
              )
            "
            @click="toggleLang(code)"
          >
            <span class="flex items-center gap-1.5">
              <span class="font-mono font-semibold">{{ code }}</span>
              <span class="opacity-80">{{ t(`settings.langName.${code}`) }}</span>
            </span>
            <Check v-if="langs.includes(code)" class="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>

        <!-- 自定义语言代码 -->
        <div class="flex flex-wrap items-center gap-1.5">
          <span
            v-for="code in extraLangs"
            :key="code"
            class="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-xs font-medium text-primary"
          >
            {{ code }}
            <button
              type="button"
              class="cursor-pointer rounded-sm hover:text-destructive"
              :aria-label="t('common.remove')"
              @click="toggleLang(code)"
            >
              <X class="h-3 w-3" />
            </button>
          </span>
          <div class="flex items-center gap-1.5">
            <UiInput
              v-model="customLang"
              class="h-7 w-48 font-mono text-xs"
              :placeholder="t('settings.ruleCustomLangPlaceholder')"
              @keydown.enter.stop.prevent="addCustomLang"
            />
            <UiButton
              variant="outline"
              size="sm"
              class="h-7 px-2"
              :disabled="!customLang.trim()"
              @click="addCustomLang"
            >
              <Plus class="h-3.5 w-3.5" />
            </UiButton>
          </div>
        </div>

        <p
          v-if="type === 'NONE' && langs.length > 0"
          class="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400"
        >
          <Info class="h-3.5 w-3.5 shrink-0" />
          <span>{{ t('settings.ruleNoneTypeLangHint') }}</span>
        </p>
        <p v-else class="text-xs text-muted-foreground">
          {{ t('settings.ruleLangsHint') }}
        </p>
      </div>

      <!-- 4. 实时规则预览 -->
      <div class="rounded-md border bg-muted/40 px-3 py-2.5 text-xs">
        <div class="mb-1.5 font-medium text-muted-foreground">
          {{ t('settings.rulePreviewLabel') }}
        </div>
        <div v-if="!trimmedWord" class="text-muted-foreground">
          {{ t('settings.rulePreviewPlaceholder') }}
        </div>
        <div v-else-if="!hasMapping" class="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
          <AlertCircle class="h-3.5 w-3.5 shrink-0" />
          {{ t('settings.ruleNeedMapping') }}
        </div>
        <div v-else class="flex flex-wrap items-center gap-1.5">
          <span>{{ t('settings.rulePreviewWhen', { word: trimmedWord }) }}</span>
          <ArrowRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span
            v-for="code in sortedLangs"
            :key="code"
            class="rounded bg-secondary px-1.5 py-0.5 font-mono font-medium text-secondary-foreground"
          >
            {{ code }}
          </span>
          <span
            v-if="type"
            class="rounded border px-1.5 py-0.5 font-medium"
            :class="TYPE_BADGE_CLASS[type]"
          >
            {{ t(SUBTITLE_TYPE_I18N_KEY[type]) }}
          </span>
          <span v-else class="text-muted-foreground">
            ({{ t('settings.ruleTabLangOnly') }})
          </span>
        </div>
      </div>

      <!-- 底部操作栏 -->
      <div class="flex items-center justify-between gap-2 pt-1">
        <div>
          <UiButton
            v-if="editingRule"
            variant="ghost"
            size="sm"
            class="text-destructive hover:bg-destructive/10 hover:text-destructive"
            @click="handleDelete"
          >
            <Trash2 class="h-3.5 w-3.5" /> {{ t('common.delete') }}
          </UiButton>
        </div>
        <div class="flex items-center gap-2">
          <UiButton variant="outline" size="sm" @click="open = false">
            {{ t('common.cancel') }}
          </UiButton>
          <UiButton
            size="sm"
            data-probe="subtitle-rule-save"
            :disabled="!canSave"
            @click="submit"
          >
            {{ editingRule ? t('common.save') : t('common.add') }}
          </UiButton>
        </div>
      </div>
    </div>
  </UiDialog>
</template>
