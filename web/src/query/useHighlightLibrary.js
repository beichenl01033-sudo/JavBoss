import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchHighlights } from '@/features/highlights/api'
import { fetchVideos } from '@/features/video/api'
import { fetchJavs } from '@/features/jav/api'
import { appendHighlightBatch, loadHighlightBatch } from '@/features/highlights/library'
import { getErrorMessage } from '@/utils/errors'

const emptyLibrary = () => ({ groups: [], total: 0, nextOffset: 0, hasMore: false })

export default function useHighlightLibrary(snapshot) {
  const [data, setData] = useState(emptyLibrary)
  const [status, setStatus] = useState('initial')
  const [error, setError] = useState('')
  const [moreError, setMoreError] = useState('')
  const current = useRef(data)
  const request = useRef(null)

  const load = useCallback(
    async ({ append = false, reset = false } = {}) => {
      // Guard synchronously: an observer and a click can arrive before React paints.
      if (append && (request.current || !current.current.hasMore)) return
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      if (reset) {
        current.current = emptyLibrary()
        setData(current.current)
      }
      setStatus(append ? 'more' : current.current.nextOffset ? 'refresh' : 'initial')
      setError('')
      setMoreError('')
      // Refresh the loaded prefix rather than jumping back to the first batch.
      const targetOffset = append
        ? current.current.nextOffset + 1
        : Math.max(1, current.current.nextOffset)
      let next = append ? current.current : emptyLibrary()
      try {
        do {
          const batch = await loadHighlightBatch({
            snapshot,
            offset: next.nextOffset,
            fetcher: snapshot.jav ? fetchJavs : fetchVideos,
            fetchMarks: fetchHighlights,
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          next = appendHighlightBatch(next, batch)
        } while (next.hasMore && next.nextOffset < targetOffset)
        current.current = next
        setData(next)
      } catch (err) {
        if (!controller.signal.aborted) {
          if (append) setMoreError(getErrorMessage(err))
          else setError(getErrorMessage(err))
        }
      } finally {
        if (request.current === controller && !controller.signal.aborted) {
          request.current = null
          setStatus('idle')
        }
      }
    },
    [snapshot]
  )

  const refresh = useCallback(() => load(), [load])
  const loadMore = useCallback(() => load({ append: true }), [load])
  useEffect(() => {
    void load({ reset: true })
    return () => request.current?.abort()
  }, [load])
  useEffect(() => {
    window.addEventListener('javboss-highlights-changed', refresh)
    return () => window.removeEventListener('javboss-highlights-changed', refresh)
  }, [refresh])

  return {
    data,
    loading: status === 'initial',
    refreshing: status === 'refresh',
    loadingMore: status === 'more',
    error,
    moreError,
    refresh,
    loadMore,
  }
}
