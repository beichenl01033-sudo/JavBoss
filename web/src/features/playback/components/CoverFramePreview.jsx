import { useEffect, useRef, useState } from 'react'
import { fetchVideoHoverClip, fetchVideoPreview } from '@/features/playback/api'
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
// Frames fill in while a clip that is not ready yet is being built.
const CLIP_GRACE = 600
const CLIP_RETRY_DELAY = 2000
const MAX_CLIP_ATTEMPTS = 20
const MAX_CACHED_CLIPS = 40

// Object URLs survive re-renders and re-hovers; the oldest are released first.
const frameCache = new Map()
const clipCache = new Map()

function cacheKey(videoId, locationId, second) {
  return `${videoId}:${locationId || ''}:${second}`
}

function remember(cache, limit, key, url) {
  cache.set(key, url)
  while (cache.size > limit) {
    const [oldestKey, oldestUrl] = cache.entries().next().value
    URL.revokeObjectURL(oldestUrl)
    cache.delete(oldestKey)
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
 * Hover preview for a video cover. After a short hover it plays a silent clip of
 * one-second excerpts spread across the video, built and cached by the server on first
 * use. Until the clip is ready, frames from the timeline preview endpoint cycle in its
 * place. Moving the pointer sideways scrubs either one.
 * It listens on its parent (the cover) and never takes pointer events itself, so the
 * cover's own buttons keep working.
 */
export default function CoverFramePreview({ videoId, locationId, durationSec, enabled = true }) {
  const rootRef = useRef(null)
  const videoRef = useRef(null)
  const seconds = frameSeconds(durationSec)
  const secondsKey = seconds.join(',')
  const usable = enabled && Number(videoId) > 0 && seconds.length > 0
  const clipKey = cacheKey(videoId, locationId, 'clip')
  const [active, setActive] = useState(false)
  const [index, setIndex] = useState(0)
  const [frames, setFrames] = useState({})
  const [clipUrl, setClipUrl] = useState(null)
  const [framesWanted, setFramesWanted] = useState(false)
  const scrubbedAtRef = useRef(0)
  const startIndexRef = useRef(0)

  useEffect(() => {
    const cover = rootRef.current?.parentElement
    if (!usable || !cover) return undefined
    let timer = null
    const ratioAt = (event) => {
      const rect = cover.getBoundingClientRect()
      if (!rect.width) return 0
      return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    }
    const indexAt = (ratio) => Math.min(FRAME_COUNT - 1, Math.floor(ratio * FRAME_COUNT))
    const onEnter = (event) => {
      if (event.pointerType !== 'mouse') return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        startIndexRef.current = indexAt(ratioAt(event))
        setIndex(startIndexRef.current)
        setActive(true)
      }, HOVER_DELAY)
    }
    const onMove = (event) => {
      if (event.pointerType !== 'mouse') return
      scrubbedAtRef.current = Date.now()
      const ratio = ratioAt(event)
      setIndex(indexAt(ratio))
      const video = videoRef.current
      if (video && Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = Math.min(video.duration - 0.05, ratio * video.duration)
      }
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

  // Request the clip; the server answers 503 while it is busy building other clips.
  useEffect(() => {
    if (!active || !usable) return undefined
    const cached = clipCache.get(clipKey)
    setClipUrl(cached || null)
    setFramesWanted(false)
    if (cached) return undefined
    const controller = new AbortController()
    const grace = window.setTimeout(() => setFramesWanted(true), CLIP_GRACE)
    ;(async () => {
      for (let attempt = 0; attempt < MAX_CLIP_ATTEMPTS; attempt += 1) {
        try {
          const blob = await fetchVideoHoverClip(videoId, locationId, controller.signal)
          const url = URL.createObjectURL(blob)
          remember(clipCache, MAX_CACHED_CLIPS, clipKey, url)
          setClipUrl(url)
          return
        } catch (error) {
          if (controller.signal.aborted) return
          setFramesWanted(true)
          if (error?.status !== 503) return
          await wait(CLIP_RETRY_DELAY, controller.signal)
        }
      }
    })().catch(() => {})
    return () => {
      window.clearTimeout(grace)
      controller.abort()
    }
  }, [active, usable, videoId, locationId, clipKey])

  // Load frames one at a time, starting where the pointer entered.
  const loadFrames = active && usable && framesWanted && !clipUrl
  useEffect(() => {
    if (!loadFrames) return undefined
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
            remember(frameCache, MAX_CACHED_FRAMES, key, url)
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
  }, [loadFrames, videoId, locationId, secondsKey])

  // Slideshow: advance to the next loaded frame unless the user is scrubbing.
  const slideshow = active && !clipUrl
  useEffect(() => {
    if (!slideshow) return undefined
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
  }, [slideshow, frames])

  if (!usable) return <span ref={rootRef} hidden />
  const shown = frames[index]
  const playingClip = active && Boolean(clipUrl)
  const loadedCount = playingClip ? FRAME_COUNT : Object.keys(frames).length
  return (
    <div
      ref={rootRef}
      className={`cover-frame-preview ${active ? 'cover-frame-preview--active' : ''}`}
      aria-hidden="true"
      data-mode={active ? (playingClip ? 'clip' : 'frames') : undefined}
      data-frame-index={active ? index : undefined}
      data-loaded={active ? loadedCount : undefined}
    >
      {active && shown ? <img className="cover-frame-preview__image" src={shown} alt="" /> : null}
      {playingClip ? (
        <video
          ref={videoRef}
          className="cover-frame-preview__video"
          src={clipUrl}
          muted
          autoPlay
          loop
          playsInline
          disablePictureInPicture
          onTimeUpdate={(event) => {
            const video = event.currentTarget
            if (!(video.duration > 0)) return
            setIndex(
              Math.min(
                FRAME_COUNT - 1,
                Math.floor((video.currentTime / video.duration) * FRAME_COUNT)
              )
            )
          }}
        />
      ) : null}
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
              } ${playingClip || frames[position] ? 'cover-frame-preview__tick--loaded' : ''}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
