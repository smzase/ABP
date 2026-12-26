import { ref, watch, type Ref } from 'vue'

const resolvedCache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

/** 解析并缓存远程或本地封面引用，返回可直接用于 <img src> 的 data URL。 */
export async function resolveCoverSource(raw: string): Promise<string> {
  const source = raw.trim()
  if (!source) return ''
  if (source.startsWith('data:image/')) return source
  const hit = resolvedCache.get(source)
  if (hit) return hit
  const existing = inflight.get(source)
  if (existing) return existing
  const promise = (async () => {
    try {
      const dataUrl = await window.api.resolveCover(source)
      if (dataUrl) {
        resolvedCache.set(source, dataUrl)
        return dataUrl
      }
      return ''
    } catch {
      return ''
    } finally {
      inflight.delete(source)
    }
  })()
  inflight.set(source, promise)
  return promise
}

/** 响应式解析封面源，内置防竞态与内存缓存。 */
export function useCoverSrc(source: () => string | undefined | null): Ref<string> {
  const url = ref('')
  let seq = 0
  watch(
    source,
    (raw) => {
      const trimmed = (raw ?? '').trim()
      const current = ++seq
      if (!trimmed) {
        url.value = ''
        return
      }
      if (trimmed.startsWith('data:image/')) {
        url.value = trimmed
        return
      }
      const cached = resolvedCache.get(trimmed)
      if (cached) {
        url.value = cached
        return
      }
      url.value = ''
      void resolveCoverSource(trimmed).then((resolved) => {
        if (current === seq) url.value = resolved
      })
    },
    { immediate: true }
  )
  return url
}
