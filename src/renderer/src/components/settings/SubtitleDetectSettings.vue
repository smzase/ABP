<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowRight,
  ChevronDown,
  FlaskConical,
  HelpCircle,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Undo2,
  X
} from '@lucide/vue'
import {
  SUBTITLE_TYPES,
  type LanguageCode,
  type SubtitleDetectRule,
  type SubtitleType
} from '@shared/types.ts'
import { DEFAULT_LANGUAGES, SUBTITLE_TYPE_I18N_KEY, sortLanguages } from '@shared/constants.ts'
import {
  detectSubtitle,
  DEFAULT_SUBTITLE_RULES,
  SUBTITLE_PRESET_VERSION,
  updateSubtitlePresets
} from '@shared/subtitle-detect.ts'
import { parseFileName } from '@shared/parse-name.ts'
import { inferSubtitleType } from '@shared/torrent-profile.ts'
import { useAppStore } from '@renderer/stores/app.ts'
import UiInput from '@renderer/components/ui/UiInput.vue'
import UiButton from '@renderer/components/ui/UiButton.vue'
import UiBadge from '@renderer/components/ui/UiBadge.vue'
import UiCard from '@renderer/components/ui/UiCard.vue'
import UiTooltip from '@renderer/components/ui/UiTooltip.vue'
import SubtitleRuleDialog from './SubtitleRuleDialog.vue'
import { cn } from '@renderer/lib/utils.ts'
import { confirm } from '@renderer/lib/confirm.ts'

/**
 * 字幕识别设置：
 * 1. 顶栏概览 + 可展开匹配规则说明 + 更新/重置预设
 * 2. 实时测试区：输入或点击示例，直观展示识别出的语言/类型、容器兜底提示与命中词条链
 * 3. 统一规则词库：按类型筛选、关键词搜索、语义分组与响应式两列展示，点击即可统一新增/编辑
 */
const { t } = useI18n()
const app = useAppStore()

const rules = computed(() => app.data.settings.subtitleDetect.rules)

// 为每条规则对象分配稳定的运行期 key，避免编辑 word 或存在同名条目时复用错位
const ruleKeys = new WeakMap<SubtitleDetectRule, number>()
let nextRuleKey = 1
function ruleKey(rule: SubtitleDetectRule): number {
  let key = ruleKeys.get(rule)
  if (!key) {
    key = nextRuleKey++
    ruleKeys.set(rule, key)
  }
  return key
}

// ---------- 说明面板与预设操作 ----------
const showGuide = ref(false)
const presetMessage = ref('')
const lastDeleted = ref<{ rule: SubtitleDetectRule; index: number } | null>(null)

async function resetPresets(): Promise<void> {
  if (
    !(await confirm({
      title: t('settings.resetPresetsConfirm'),
      description: t('settings.resetPresetsDescription'),
      confirmText: t('common.reset'),
      destructive: true
    }))
  ) {
    return
  }
  app.data.settings.subtitleDetect.rules = structuredClone(DEFAULT_SUBTITLE_RULES)
  app.data.settings.subtitleDetect.presetVersion = SUBTITLE_PRESET_VERSION
  lastDeleted.value = null
  presetMessage.value = t('settings.presetsReset')
}

function updatePresets(): void {
  const result = updateSubtitlePresets(
    app.data.settings.subtitleDetect.rules,
    app.data.settings.subtitleDetect.presetVersion
  )
  app.data.settings.subtitleDetect.rules = result.rules
  app.data.settings.subtitleDetect.presetVersion = result.presetVersion
  lastDeleted.value = null
  presetMessage.value =
    result.added > 0
      ? t('settings.presetsUpdated', { count: result.added })
      : t('settings.presetsCurrent')
}

// ---------- 样式与文案映射 ----------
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

function langTooltip(code: string): string {
  return DEFAULT_LANGUAGES.includes(code) ? `${code} · ${t(`settings.langName.${code}`)}` : code
}

// ---------- 实时识别测试 ----------
const testName = ref('')

const TEST_SAMPLES: Array<{ labelKey: string; value: string }> = [
  {
    labelKey: 'settings.testSampleCombo',
    value: '[三明治摆烂组] 少女怪兽焦糖味 - 08 [简繁日内封][HEVC-10bit 1080P].mkv'
  },
  {
    labelKey: 'settings.testSampleChiMkv',
    value: '[Sub] Anime Title - S01E08 [CHI_JPN][WebRip 1080P].mkv'
  },
  {
    labelKey: 'settings.testSampleJpscMp4',
    value: '[Nekomoe kissaten][Anime Title][11][1080p][JPSC].mp4'
  }
]

const testResult = computed(() =>
  testName.value.trim() ? detectSubtitle(testName.value, rules.value) : null
)

const testInference = computed<{ type: SubtitleType; source: string } | null>(() => {
  if (!testResult.value || testResult.value.subtitleType) return null
  const parsed = parseFileName(testName.value, rules.value)
  if (parsed.subtitleType) {
    return { type: parsed.subtitleType, source: t('settings.testInferredByTrack') }
  }
  if (testResult.value.languages.length === 0) return null
  const inferred = inferSubtitleType(parsed.format, testResult.value.languages, null)
  return {
    type: inferred,
    source: parsed.format || t('settings.testInferredDefault')
  }
})

const matchedHitEntries = computed(() => {
  if (!testResult.value || testResult.value.hits.length === 0) return []
  const byWord = new Map<string, SubtitleDetectRule>()
  const sorted = [...rules.value]
    .filter((r) => r.word.trim().length > 0)
    .sort((a, b) => b.word.length - a.word.length)
  for (const rule of sorted) {
    const key = rule.word.toLocaleUpperCase()
    if (!byWord.has(key)) byWord.set(key, rule)
  }
  let winnerFound = false
  const seen = new Set<string>()
  return testResult.value.hits.flatMap((word) => {
    const key = word.toLocaleUpperCase()
    if (seen.has(key)) return []
    seen.add(key)
    const rule = byWord.get(key)
    if (!rule) return []
    const isTypeWinner = !winnerFound && rule.type !== null
    if (isTypeWinner) winnerFound = true
    return [{ rule, isTypeWinner }]
  })
})

const hitWordSet = computed(
  () => new Set(matchedHitEntries.value.map((entry) => entry.rule.word.toLocaleUpperCase()))
)

function isRuleHit(rule: SubtitleDetectRule): boolean {
  return hitWordSet.value.has(rule.word.toLocaleUpperCase())
}

// ---------- 词库筛选、搜索与分组 ----------
type FilterKey = 'all' | 'langOnly' | SubtitleType
type GroupKey = 'combo' | 'typeOnly' | 'langOnly'

const activeFilter = ref<FilterKey>('all')
const searchQuery = ref('')
const hitsOnly = ref(false)
const collapsedGroups = ref<Record<GroupKey, boolean>>({
  combo: true,
  typeOnly: true,
  langOnly: true
})

watch(
  () => hitWordSet.value.size,
  (size) => {
    if (size === 0 && hitsOnly.value) hitsOnly.value = false
  }
)

const filterTabs = computed<
  Array<{ key: FilterKey; label: string; count: number; dotClass?: string }>
>(() => [
  { key: 'all', label: t('common.all'), count: rules.value.length },
  {
    key: 'langOnly',
    label: t('settings.ruleTabLangOnly'),
    count: rules.value.filter((r) => r.type === null).length
  },
  ...SUBTITLE_TYPES.map((st) => ({
    key: st as FilterKey,
    label: t(SUBTITLE_TYPE_I18N_KEY[st]),
    count: rules.value.filter((r) => r.type === st).length,
    dotClass: TYPE_DOT_CLASS[st]
  }))
])

function matchesFilter(rule: SubtitleDetectRule, filter: FilterKey): boolean {
  if (filter === 'all') return true
  if (filter === 'langOnly') return rule.type === null
  return rule.type === filter
}

function matchesSearch(rule: SubtitleDetectRule, rawQuery: string): boolean {
  const query = rawQuery.trim().toLocaleLowerCase()
  if (!query) return true
  if (rule.word.toLocaleLowerCase().includes(query)) return true
  for (const lang of rule.langs) {
    if (lang.toLocaleLowerCase().includes(query)) return true
    if (DEFAULT_LANGUAGES.includes(lang) && t(`settings.langName.${lang}`).toLocaleLowerCase().includes(query)) {
      return true
    }
  }
  if (rule.type) {
    if (t(SUBTITLE_TYPE_I18N_KEY[rule.type]).toLocaleLowerCase().includes(query)) return true
    if (t(`settings.subtitleShort.${rule.type}`).toLocaleLowerCase().includes(query)) return true
  } else if (t('settings.ruleTabLangOnly').toLocaleLowerCase().includes(query)) {
    return true
  }
  return false
}

function sortByPriority(list: SubtitleDetectRule[]): SubtitleDetectRule[] {
  return [...list].sort((a, b) => b.word.length - a.word.length)
}

const searchMatchedRules = computed(() => {
  const list = rules.value.filter((rule) => {
    if (hitsOnly.value && !isRuleHit(rule)) return false
    return matchesSearch(rule, searchQuery.value)
  })
  return sortByPriority(list)
})

const visibleRules = computed(() =>
  searchMatchedRules.value.filter((rule) => matchesFilter(rule, activeFilter.value))
)

const isGroupedMode = computed(
  () => activeFilter.value === 'all' && !searchQuery.value.trim() && !hitsOnly.value
)

const groupedSections = computed<
  Array<{ key: GroupKey; title: string; desc: string; items: SubtitleDetectRule[] }>
>(() => {
  const combo = sortByPriority(rules.value.filter((r) => r.type !== null && r.langs.length > 0))
  const typeOnly = sortByPriority(rules.value.filter((r) => r.type !== null && r.langs.length === 0))
  const langOnly = sortByPriority(rules.value.filter((r) => r.type === null))
  return [
    {
      key: 'combo' as GroupKey,
      title: t('settings.ruleGroupCombo'),
      desc: t('settings.ruleGroupComboDesc'),
      items: combo
    },
    {
      key: 'typeOnly' as GroupKey,
      title: t('settings.ruleGroupTypeOnly'),
      desc: t('settings.ruleGroupTypeOnlyDesc'),
      items: typeOnly
    },
    {
      key: 'langOnly' as GroupKey,
      title: t('settings.ruleGroupLangOnly'),
      desc: t('settings.ruleGroupLangOnlyDesc'),
      items: langOnly
    }
  ].filter((section) => section.items.length > 0)
})

const displayBlocks = computed<
  Array<{
    key: string
    groupKey?: GroupKey
    title?: string
    desc?: string
    items: SubtitleDetectRule[]
  }>
>(() => {
  if (isGroupedMode.value) {
    return groupedSections.value.map((section) => ({
      key: section.key,
      groupKey: section.key,
      title: section.title,
      desc: section.desc,
      items: section.items
    }))
  }
  return visibleRules.value.length > 0 ? [{ key: 'filtered', items: visibleRules.value }] : []
})

function toggleGroup(key: GroupKey): void {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [key]: !collapsedGroups.value[key]
  }
}

// ---------- 新增 / 编辑 / 删除 / 撤销 ----------
const dialogOpen = ref(false)
const editingRule = ref<SubtitleDetectRule | null>(null)
const dialogInitialWord = ref('')
const dialogInitialType = ref<SubtitleType | null>(null)

function defaultTypeForCurrentFilter(): SubtitleType | null {
  return (SUBTITLE_TYPES as readonly string[]).includes(activeFilter.value)
    ? (activeFilter.value as SubtitleType)
    : null
}

function openAdd(prefillWord = ''): void {
  editingRule.value = null
  dialogInitialWord.value = prefillWord
  dialogInitialType.value = defaultTypeForCurrentFilter()
  dialogOpen.value = true
}

function openEdit(rule: SubtitleDetectRule): void {
  editingRule.value = rule
  dialogInitialWord.value = ''
  dialogInitialType.value = null
  dialogOpen.value = true
}

function onSaveRule(payload: { word: string; langs: LanguageCode[]; type: SubtitleType | null }): void {
  if (editingRule.value) {
    editingRule.value.word = payload.word
    editingRule.value.langs = [...payload.langs]
    editingRule.value.type = payload.type
  } else {
    rules.value.push({
      word: payload.word,
      langs: [...payload.langs],
      type: payload.type
    })
  }
}

function removeRule(rule: SubtitleDetectRule): void {
  const index = rules.value.indexOf(rule)
  if (index < 0) return
  lastDeleted.value = {
    rule: { word: rule.word, langs: [...rule.langs], type: rule.type },
    index
  }
  rules.value.splice(index, 1)
}

function undoDelete(): void {
  if (!lastDeleted.value) return
  const { rule, index } = lastDeleted.value
  const duplicate = rules.value.some(
    (item) => item.word.trim().toLocaleUpperCase() === rule.word.trim().toLocaleUpperCase()
  )
  if (!duplicate) {
    const insertAt = Math.min(index, rules.value.length)
    rules.value.splice(insertAt, 0, rule)
  }
  lastDeleted.value = null
}
</script>

<template>
  <div class="@container flex max-w-5xl flex-col gap-4 pb-6">
    <!-- 1. 顶部标题与预设管理 -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-base font-semibold">{{ t('settings.subtitleDetect') }}</h3>
          <UiBadge variant="secondary">{{ t('settings.ruleCount', { count: rules.length }) }}</UiBadge>
        </div>
        <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>{{ t('settings.detectIntro') }}</span>
          <button
            type="button"
            class="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
            :aria-expanded="showGuide"
            @click="showGuide = !showGuide"
          >
            <HelpCircle class="h-3.5 w-3.5" />
            {{ t('settings.detectGuideToggle') }}
            <ChevronDown
              class="h-3 w-3 transition-transform duration-150"
              :class="showGuide && 'rotate-180'"
            />
          </button>
        </div>
      </div>

      <div class="flex shrink-0 flex-col items-end gap-1.5">
        <div class="flex items-center gap-2">
          <UiButton variant="outline" size="sm" data-probe="update-subtitle-presets" @click="updatePresets">
            <RefreshCw class="h-3.5 w-3.5" /> {{ t('settings.updatePresets') }}
          </UiButton>
          <UiButton variant="outline" size="sm" data-probe="reset-subtitle-presets" @click="resetPresets">
            <RotateCcw class="h-3.5 w-3.5" /> {{ t('common.reset') }}
          </UiButton>
        </div>
        <span
          v-if="presetMessage"
          class="text-xs text-muted-foreground"
          role="status"
          data-probe="subtitle-preset-message"
        >
          {{ presetMessage }}
        </span>
      </div>
    </div>

    <!-- 可展开的匹配原理说明 -->
    <div
      v-if="showGuide"
      class="grid grid-cols-1 gap-3 rounded-lg border bg-muted/40 p-3.5 text-xs @2xl:grid-cols-3"
    >
      <div class="flex flex-col gap-1">
        <div class="font-medium text-foreground">1. {{ t('settings.detectGuidePriorityTitle') }}</div>
        <p class="leading-relaxed text-muted-foreground">{{ t('settings.detectGuidePriorityDesc') }}</p>
      </div>
      <div class="flex flex-col gap-1">
        <div class="font-medium text-foreground">2. {{ t('settings.detectGuideMergeTitle') }}</div>
        <p class="leading-relaxed text-muted-foreground">{{ t('settings.detectGuideMergeDesc') }}</p>
      </div>
      <div class="flex flex-col gap-1">
        <div class="font-medium text-foreground">3. {{ t('settings.detectGuideFallbackTitle') }}</div>
        <p class="leading-relaxed text-muted-foreground">{{ t('settings.detectGuideFallbackDesc') }}</p>
      </div>
    </div>

    <!-- 2. 实时识别测试区（置顶，随时可测） -->
    <UiCard class="p-4">
      <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-sm font-medium">
          <FlaskConical class="h-4 w-4 text-primary" />
          {{ t('settings.testLiveTitle') }}
        </div>
        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <span class="text-muted-foreground">{{ t('settings.testSamples') }}</span>
          <button
            v-for="sample in TEST_SAMPLES"
            :key="sample.labelKey"
            type="button"
            class="cursor-pointer rounded-md border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground"
            @click="testName = sample.value"
          >
            {{ t(sample.labelKey) }}
          </button>
        </div>
      </div>

      <div class="relative">
        <UiInput
          v-model="testName"
          data-probe="subtitle-test-input"
          :placeholder="t('settings.testPlaceholder')"
          class="pr-8 font-mono text-[13px]"
        />
        <button
          v-if="testName"
          type="button"
          class="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          :aria-label="t('common.close')"
          @click="testName = ''"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>

      <!-- 测试结果与命中词条链 -->
      <div
        v-if="testResult"
        class="mt-3 flex flex-col gap-2.5 rounded-md border bg-muted/35 p-3 text-sm"
        data-probe="subtitle-test-result"
      >
        <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.detectedLangs') }}</span>
            <UiBadge
              v-for="lang in testResult.languages"
              :key="lang"
              variant="default"
              class="font-mono"
            >
              {{ lang }}
            </UiBadge>
            <span v-if="testResult.languages.length === 0" class="text-xs text-muted-foreground">
              {{ t('settings.noneDetected') }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.detectedType') }}</span>
            <span
              v-if="testResult.subtitleType"
              class="inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium"
              :class="TYPE_BADGE_CLASS[testResult.subtitleType]"
            >
              {{ t(SUBTITLE_TYPE_I18N_KEY[testResult.subtitleType]) }}
            </span>
            <template v-else-if="testInference">
              <span class="text-xs text-muted-foreground">{{ t('settings.noneDetected') }}</span>
              <span class="rounded-md bg-secondary/80 px-2 py-0.5 text-xs text-muted-foreground">
                {{
                  t('settings.testInferredByFormat', {
                    source: testInference.source,
                    type: t(SUBTITLE_TYPE_I18N_KEY[testInference.type])
                  })
                }}
              </span>
            </template>
            <span v-else class="text-xs text-muted-foreground">{{ t('settings.noneDetected') }}</span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5 text-xs">
          <span class="text-muted-foreground">{{ t('settings.testMatchedRules') }}:</span>
          <template v-if="matchedHitEntries.length > 0">
            <UiTooltip
              v-for="entry in matchedHitEntries"
              :key="ruleKey(entry.rule)"
              :content="
                entry.isTypeWinner
                  ? `${t('settings.testClickToEdit', { word: entry.rule.word })} · ${t('settings.testWinningType')}`
                  : t('settings.testClickToEdit', { word: entry.rule.word })
              "
            >
              <button
                type="button"
                class="inline-flex cursor-pointer items-center gap-1 rounded-md border bg-card px-2 py-0.5 text-xs transition-colors hover:border-primary/60 hover:bg-accent/50"
                :class="entry.isTypeWinner && 'border-primary/50'"
                @click="openEdit(entry.rule)"
              >
                <span class="font-mono font-medium text-foreground">{{ entry.rule.word }}</span>
                <ArrowRight class="h-3 w-3 text-muted-foreground" />
                <span
                  v-if="entry.rule.langs.length > 0"
                  class="font-mono text-[11px] text-muted-foreground"
                >
                  {{ sortLanguages(entry.rule.langs).join('&') }}
                </span>
                <span
                  v-if="entry.rule.type"
                  class="inline-flex items-center gap-1 font-medium"
                  :class="entry.isTypeWinner ? 'text-primary' : 'text-muted-foreground'"
                >
                  <span class="h-1.5 w-1.5 rounded-full" :class="TYPE_DOT_CLASS[entry.rule.type]" />
                  {{ t(`settings.subtitleShort.${entry.rule.type}`) }}
                </span>
              </button>
            </UiTooltip>
          </template>
          <template v-else>
            <span class="text-muted-foreground">{{ t('settings.testNoHits') }}</span>
            <UiButton variant="outline" size="sm" class="ml-1 h-6 px-2 text-xs" @click="openAdd()">
              <Plus class="h-3 w-3" /> {{ t('settings.addRule') }}
            </UiButton>
          </template>
        </div>
      </div>
    </UiCard>

    <!-- 3. 统一规则词库 -->
    <UiCard class="flex flex-col gap-3.5 p-4">
      <!-- 词库顶栏：标题 + 搜索 + 新增按钮 -->
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex items-center gap-2">
          <h4 class="text-sm font-medium">{{ t('settings.ruleLibraryTitle') }}</h4>
          <span class="text-xs text-muted-foreground">
            {{
              visibleRules.length !== rules.length
                ? t('settings.ruleFilteredCount', { shown: visibleRules.length, total: rules.length })
                : t('settings.ruleCount', { count: rules.length })
            }}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div class="relative w-56 sm:w-64">
            <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <UiInput
              v-model="searchQuery"
              data-probe="subtitle-rule-search"
              class="h-8 pl-8 pr-7 text-xs"
              :placeholder="t('settings.ruleSearchPlaceholder')"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              :aria-label="t('common.close')"
              @click="searchQuery = ''"
            >
              <X class="h-3 w-3" />
            </button>
          </div>
          <UiButton size="sm" data-probe="subtitle-add-rule" @click="openAdd()">
            <Plus class="h-3.5 w-3.5" /> {{ t('settings.addRule') }}
          </UiButton>
        </div>
      </div>

      <!-- 分类筛选标签栏 -->
      <div class="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="tab in filterTabs"
            :key="tab.key"
            type="button"
            class="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              cn(
                activeFilter === tab.key
                  ? 'border-primary bg-primary/12 text-primary'
                  : 'border-transparent bg-secondary/70 text-muted-foreground hover:bg-accent hover:text-foreground'
              )
            "
            @click="activeFilter = tab.key"
          >
            <span v-if="tab.dotClass" class="h-2 w-2 rounded-full" :class="tab.dotClass" />
            <span>{{ tab.label }}</span>
            <span class="text-[11px] opacity-75">{{ tab.count }}</span>
          </button>
        </div>

        <button
          v-if="hitWordSet.size > 0"
          type="button"
          class="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
          :class="
            cn(
              hitsOnly
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-primary/40 bg-primary/8 text-primary hover:bg-primary/15'
            )
          "
          @click="hitsOnly = !hitsOnly"
        >
          <Sparkles class="h-3 w-3" />
          {{ t('settings.ruleTabHitsOnly') }}
          <span class="text-[11px] opacity-85">{{ hitWordSet.size }}</span>
        </button>
      </div>

      <!-- 删除撤销提示条 -->
      <div
        v-if="lastDeleted"
        class="flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-3 py-2 text-xs"
        role="status"
      >
        <span class="text-muted-foreground">
          {{ t('settings.ruleDeleted', { word: lastDeleted.rule.word }) }}
        </span>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
            @click="undoDelete"
          >
            <Undo2 class="h-3.5 w-3.5" /> {{ t('settings.undo') }}
          </button>
          <button
            type="button"
            class="cursor-pointer text-muted-foreground hover:text-foreground"
            :aria-label="t('common.close')"
            @click="lastDeleted = null"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <!-- 词库为空 -->
      <div
        v-if="rules.length === 0"
        class="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed py-10 text-center"
      >
        <p class="text-sm text-muted-foreground">{{ t('settings.ruleEmptyHint') }}</p>
        <div class="flex items-center gap-2">
          <UiButton size="sm" @click="openAdd()">
            <Plus class="h-3.5 w-3.5" /> {{ t('settings.addRule') }}
          </UiButton>
          <UiButton variant="outline" size="sm" @click="resetPresets">
            <RotateCcw class="h-3.5 w-3.5" /> {{ t('common.reset') }}
          </UiButton>
        </div>
      </div>

      <!-- 规则列表：全部视图按语义分组（默认折叠），筛选/搜索/命中视图平铺展示 -->
      <div v-else-if="displayBlocks.length > 0" class="flex flex-col gap-3">
        <section
          v-for="block in displayBlocks"
          :key="block.key"
          class="flex flex-col gap-2.5"
        >
          <button
            v-if="block.groupKey"
            type="button"
            :data-rule-group="block.groupKey"
            :aria-expanded="!collapsedGroups[block.groupKey]"
            class="flex cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/25 px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
            @click="toggleGroup(block.groupKey)"
          >
            <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span class="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ChevronDown
                  class="h-3.5 w-3.5 text-muted-foreground transition-transform duration-150"
                  :class="collapsedGroups[block.groupKey] && '-rotate-90'"
                />
                {{ block.title }}
              </span>
              <span class="text-xs text-muted-foreground">{{ block.desc }}</span>
            </div>
            <UiBadge variant="secondary" class="shrink-0">{{ block.items.length }}</UiBadge>
          </button>

          <div
            v-if="!block.groupKey || !collapsedGroups[block.groupKey]"
            class="grid grid-cols-1 gap-2 @[700px]:grid-cols-2"
          >
            <div
              v-for="rule in block.items"
              :key="ruleKey(rule)"
              class="group flex items-center gap-1.5 rounded-md border bg-background/60 px-2.5 py-1.5 transition-colors hover:border-primary/40 hover:bg-accent/35"
              :class="isRuleHit(rule) && 'border-primary bg-primary/8 ring-1 ring-primary/20'"
            >
              <button
                type="button"
                class="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left outline-none"
                @click="openEdit(rule)"
              >
                <div class="flex min-w-0 items-center gap-1.5">
                  <span
                    class="truncate font-mono text-[13px] font-medium text-foreground"
                    :title="rule.word"
                  >
                    {{ rule.word }}
                  </span>
                  <UiBadge
                    v-if="isRuleHit(rule)"
                    variant="default"
                    class="shrink-0 px-1 py-0 text-[10px]"
                  >
                    {{ t('settings.ruleHit') }}
                  </UiBadge>
                </div>

                <div class="flex shrink-0 items-center gap-1">
                  <span
                    v-for="lang in sortLanguages(rule.langs)"
                    :key="lang"
                    class="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground"
                    :title="langTooltip(lang)"
                  >
                    {{ lang }}
                  </span>
                  <span
                    v-if="rule.type"
                    class="rounded border px-1.5 py-0.5 text-[11px] font-medium"
                    :class="TYPE_BADGE_CLASS[rule.type]"
                    :title="t(SUBTITLE_TYPE_I18N_KEY[rule.type])"
                  >
                    {{ t(`settings.subtitleShort.${rule.type}`) }}
                  </span>
                  <span
                    v-if="rule.langs.length === 0 && !rule.type"
                    class="text-xs text-muted-foreground"
                  >
                    —
                  </span>
                </div>
              </button>

              <div class="flex shrink-0 items-center gap-0.5 border-l border-border/50 pl-1">
                <button
                  type="button"
                  class="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground group-hover:text-muted-foreground"
                  :title="t('common.edit')"
                  :aria-label="t('common.edit')"
                  @click="openEdit(rule)"
                >
                  <Pencil class="h-3 w-3" />
                </button>
                <button
                  type="button"
                  class="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-destructive/10 hover:text-destructive group-hover:text-muted-foreground"
                  :title="t('common.delete')"
                  :aria-label="t('common.delete')"
                  @click="removeRule(rule)"
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- 当前筛选无结果时的友好引导 -->
      <div
        v-else
        class="flex flex-col items-center justify-center gap-2.5 rounded-md border border-dashed py-8 text-center"
      >
        <template v-if="activeFilter !== 'all' && searchMatchedRules.length > 0">
          <p class="text-sm text-muted-foreground">
            {{ t('settings.ruleNoMatchInTab', { count: searchMatchedRules.length }) }}
          </p>
          <UiButton variant="outline" size="sm" @click="activeFilter = 'all'">
            {{ t('settings.ruleShowAllMatches') }}
          </UiButton>
        </template>
        <template v-else-if="searchQuery.trim()">
          <p class="text-sm text-muted-foreground">
            {{ t('settings.ruleNoMatchSearch', { query: searchQuery.trim() }) }}
          </p>
          <UiButton variant="outline" size="sm" @click="openAdd(searchQuery.trim())">
            <Plus class="h-3.5 w-3.5" />
            {{ t('settings.ruleAddFromSearch', { query: searchQuery.trim() }) }}
          </UiButton>
        </template>
        <template v-else>
          <p class="text-sm text-muted-foreground">{{ t('common.empty') }}</p>
          <UiButton variant="outline" size="sm" @click="openAdd()">
            <Plus class="h-3.5 w-3.5" /> {{ t('settings.addRule') }}
          </UiButton>
        </template>
      </div>
    </UiCard>

    <!-- 统一新增 / 编辑规则弹窗 -->
    <SubtitleRuleDialog
      v-model:open="dialogOpen"
      :editing-rule="editingRule"
      :existing-rules="rules"
      :initial-word="dialogInitialWord"
      :initial-type="dialogInitialType"
      @save="onSaveRule"
      @delete="removeRule"
      @edit-existing="openEdit"
    />
  </div>
</template>
