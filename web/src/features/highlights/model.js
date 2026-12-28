export function uniqueHighlightVideos(videos = []) {
  const seen = new Set()
  return videos.filter((video) => {
    if (!video?.id || !Number(video.highlight_count) || seen.has(Number(video.id))) return false
    seen.add(Number(video.id))
    return true
  })
}

export function highlightCount(videos) {
  return uniqueHighlightVideos(videos).reduce(
    (total, video) => total + Number(video.highlight_count),
    0
  )
}

// Snapshot filters once, then walk every page in the same deterministic order.
export async function collectHighlightVideos({ fetcher, query, jav = false, signal }) {
  const videos = []
  let offset = 0
  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const result = await fetcher({
      ...query,
      highlightOnly: true,
      highlightExclude: false,
      limit: 200,
      offset,
      signal,
    })
    const items = result?.items || []
    videos.push(...(jav ? items.flatMap((item) => item.videos || []) : items))
    offset += items.length
    if (!items.length || offset >= Number(result.total)) break
  }
  return uniqueHighlightVideos(videos)
}

export function formatHighlightTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const minutes = Math.floor(total / 60)
  const rest = String(total % 60).padStart(2, '0')
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`
}

// "看过 3 次 · 上次 2 天前" for a highlight's view statistics.
export function formatHighlightViews(view, zh, now = Date.now()) {
  const count = Number(view?.count) || 0
  if (!count) return zh('还没看过', 'Not viewed yet')
  const last = Date.parse(view.last_viewed_at)
  const ago = Number.isFinite(last) ? formatViewedAgo(now - last, zh) : ''
  return zh(`看过 ${count} 次`, `Viewed ${count}×`) + (ago ? ` · ${ago}` : '')
}

function formatViewedAgo(elapsed, zh) {
  const minutes = Math.max(0, Math.floor(elapsed / 60000))
  if (minutes < 1) return zh('刚刚', 'just now')
  if (minutes < 60) return zh(`${minutes} 分钟前`, `${minutes} min ago`)
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return zh(`${hours} 小时前`, `${hours} h ago`)
  const days = Math.floor(hours / 24)
  if (days < 30) return zh(`${days} 天前`, `${days} d ago`)
  const months = Math.floor(days / 30)
  if (months < 12) return zh(`${months} 个月前`, `${months} mo ago`)
  return zh(`${Math.floor(months / 12)} 年前`, `${Math.floor(months / 12)} y ago`)
}

// Views keyed by mark time, matching GET /videos/:id/highlights "views".
export function highlightViewsByTime(doc) {
  return new Map((doc?.views || []).map((view) => [Number(view.time), view]))
}
