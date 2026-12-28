import { useEffect, useRef, useState } from 'react'
import { fetchVideoPreview } from '@/features/playback/api'
import { zh } from '@/utils/i18n'
import '@/features/playback/components/CoverFramePreview.css'

const FRAME_COUNT = 10
const HOVER_DELAY = 300
const CYCLE_INTERVAL = 700
// Scrubbing pauses the slideshow; it resumes once the pointer rests this long.
const SCRUB_PAUSE = 1200
const RETRY_DELAY = 1500
const MAX_RETRIES = 2
const MAX_CACHED_FRAMES = 300

// Object URLs survive re-renders and re-hovers; the oldest are released first.
const frameCache = new Map()

function cacheKey(videoId, locationId, second) {
  return `${videoId}:${locationId || ''}:${second}`
}

function rememberFrame(key, url) {
  frameCache.set(key, url)
  while (frameCache.size > MAX_CACHED_FRAMES) {
    const [oldestKey, oldestUrl] = frameCache.entries().next().value
    URL.revokeObjectURL(oldestUrl)
    frameCache.delete(oldestKey)
  }
}

export function frameSeconds(durationSec, count = FRAME_COUNT) {
  const duration = Number(durationSec)
  if (!Number.isFinite(duration) || duration <= 0) return []
  return Array.from({ length: count }, (_, index) =>
    Math.min(Math.floor(duration - 1), Math.floor((duration * (index + 0.5)) / count))
  ).map((second) => Math.max(0, second))
}

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = window.setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true }
    )
  })

/**
 * Hover preview for a video cover: after a short hover it cycles through frames spread
 * across the video, and moving the pointer sideways scrubs to the matching frame.
 * It listens on its parent (the cover) and never takes pointer events itself, so the
 * cover's own buttons keep working. Frames come from the player's timeline preview
 * endpoint, one request at a time, which the server caches on disk.
 */
export default function CoverFramePreview({ videoId, locationId, durationSec, enabled = true }) {
  const rootRef = useRef(null)
  const seconds = frameSeconds(durationSec)
  const secondsKey = seconds.join(',')
  const usable = enabled && Number(videoId) > 0 && seconds.length > 0
  const [active, setActive] = useState(false)
  const [index, setIndex] = useState(0)
  const [frames, setFrames] = useState({})
  const scrubbedAtRef = useRef(0)
  const startIndexRef = useRef(0)

  useEffect(() => {
    const cover = rootRef.current?.parentElement
    if (!usable || !cover) return undefined
    let timer = null
    const indexAt = (event) => {
      const rect = cover.getBoundingClientRect()
      if (!rect.width) return 0
      const ratio = (event.clientX - rect.left) / rect.width
      return Math.min(FRAME_COUNT - 1, Math.max(0, Math.floor(ratio * FRAME_COUNT)))
    }
    const onEnter = (event) => {
      if (event.pointerType !== 'mouse') return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        startIndexRef.current = indexAt(event)
        setIndex(startIndexRef.current)
        setActive(true)
      }, HOVER_DELAY)
    }
    const onMove = (event) => {
      if (event.pointerType !== 'mouse') return
      scrubbedAtRef.current = Date.now()
      setIndex(indexAt(event))
    }
    const onLeave = () => {
      window.clearTimeout(timer)
      setActive(false)
    }
    cover.addEventListener('pointerenter', onEnter)
    cover.addEventListener('pointermove', onMove)
    cover.addEventListener('pointerleave', onLeave)
    return () => {
      window.clearTimeout(timer)
      cover.removeEventListener('pointerenter', onEnter)
      cover.removeEventListener('pointermove', onMove)
      cover.removeEventListener('pointerleave', onLeave)
    }
  }, [usable])

  // Load frames one at a time, starting where the pointer entered.
  useEffect(() => {
    if (!active || !usable) return undefined
    const controller = new AbortController()
    const list = secondsKey.split(',').map(Number)
    const order = list.map((_, offset) => (startIndexRef.current + offset) % list.length)
    const known = {}
    for (const [position, second] of list.entries()) {
      const url = frameCache.get(cacheKey(videoId, locationId, second))
      if (url) known[position] = url
    }
    setFrames(known)
    ;(async () => {
      for (const position of order) {
        if (known[position]) continue
        const key = cacheKey(videoId, locationId, list[position])
        for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
          try {
            const blob = await fetchVideoPreview(
              videoId,
              locationId,
              list[position],
              controller.signal
            )
            const url = URL.createObjectURL(blob)
            rememberFrame(key, url)
            setFrames((current) => ({ ...current, [position]: url }))
            break
          } catch {
            if (controller.signal.aborted) return
            // The server limits concurrent previews; wait and retry before skipping.
            if (attempt < MAX_RETRIES) await wait(RETRY_DELAY, controller.signal)
          }
        }
      }
    })().catch(() => {})
    return () => controller.abort()
  }, [active, usable, videoId, locationId, secondsKey])

  // Slideshow: advance to the next loaded frame unless the user is scrubbing.
  useEffect(() => {
    if (!active) return undefined
    const timer = window.setInterval(() => {
      if (Date.now() - scrubbedAtRef.current < SCRUB_PAUSE) return
      setIndex((current) => {
        for (let step = 1; step <= FRAME_COUNT; step += 1) {
          const next = (current + step) % FRAME_COUNT
          if (frames[next]) return next
        }
        return current
      })
    }, CYCLE_INTERVAL)
    return () => window.clearInterval(timer)
  }, [active, frames])

  if (!usable) return <span ref={rootRef} hidden />
  const shown = frames[index]
  const loadedCount = Object.keys(frames).length
  return (
    <div
      ref={rootRef}
      className={`cover-frame-preview ${active ? 'cover-frame-preview--active' : ''}`}
      aria-hidden="true"
      data-frame-index={active ? index : undefined}
      data-loaded={active ? loadedCount : undefined}
    >
      {active && shown ? <img className="cover-frame-preview__image" src={shown} alt="" /> : null}
      {active ? (
        <div
          className="cover-frame-preview__bar"
          title={zh('悬停预览', 'Hover preview')}
          style={{ '--frame-count': FRAME_COUNT }}
        >
          {seconds.map((second, position) => (
            <span
              key={second + '-' + position}
              className={`cover-frame-preview__tick ${
                position === index ? 'cover-frame-preview__tick--current' : ''
              } ${frames[position] ? 'cover-frame-preview__tick--loaded' : ''}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
