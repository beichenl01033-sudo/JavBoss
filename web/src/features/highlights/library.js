import { uniqueHighlightVideos } from '@/features/highlights/model'

export const HIGHLIGHT_PAGE_SIZE = 8

// Batch the existing catalog, not individual marks. A video's marks stay together,
// and the same query snapshot drives both browsing and cross-page playback.
export async function loadHighlightBatch({ snapshot, offset = 0, fetcher, fetchMarks, signal }) {
  const result = await fetcher({
    ...snapshot.query,
    highlightOnly: true,
    highlightExclude: false,
    limit: HIGHLIGHT_PAGE_SIZE,
    offset,
    signal,
  })
  const entries = result.items || []
  const videos = uniqueHighlightVideos(
    snapshot.jav
      ? entries.flatMap((work) =>
          (work.videos || []).map((video) => ({
            ...video,
            jav: { code: work.code, title: work.title },
          }))
        )
      : entries
  )
  const groups = await Promise.all(
    videos.map(async (video) => {
      try {
        return { video, doc: await fetchMarks(video.id, { signal }) }
      } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw error
        return { video, error }
      }
    })
  )
  const total = Number(result.total) || 0
  const nextOffset = offset + entries.length
  return { groups, total, nextOffset, hasMore: entries.length > 0 && nextOffset < total }
}

export function appendHighlightBatch(current, batch) {
  const groups = new Map(current.groups.map((group) => [Number(group.video.id), group]))
  for (const group of batch.groups) groups.set(Number(group.video.id), group)
  return { ...batch, groups: [...groups.values()] }
}

export function highlightQueueStart(videos, video, time) {
  const startIndex = videos.findIndex((item) => Number(item.id) === Number(video.id))
  if (startIndex < 0) return null
  return {
    startIndex,
    videos: videos.map((item, index) =>
      index === startIndex ? { ...item, highlight_time: time } : item
    ),
  }
}
