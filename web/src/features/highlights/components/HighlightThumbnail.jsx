import { useEffect, useRef, useState } from 'react'
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined'
import { fetchVideoPreview } from '@/features/playback/api'
import { getErrorMessage } from '@/utils/errors'
import { zh } from '@/utils/i18n'

export default function HighlightThumbnail({ video, time, queue, scrollRoot }) {
  const target = useRef(null)
  const [visible, setVisible] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return undefined
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { root: scrollRoot.current, rootMargin: '80px' }
    )
    observer.observe(target.current)
    return () => observer.disconnect()
  }, [scrollRoot])

  useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    let objectURL = ''
    setError('')
    void queue(
      () => fetchVideoPreview(video.id, video.location_id, time, controller.signal),
      controller.signal
    )
      .then((blob) => {
        if (controller.signal.aborted) return
        objectURL = URL.createObjectURL(blob)
        setSrc(objectURL)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(getErrorMessage(err))
      })
    return () => {
      controller.abort()
      if (objectURL) URL.revokeObjectURL(objectURL)
    }
  }, [visible, video.id, video.location_id, time, queue, attempt])

  return (
    <div ref={target} className="highlight-frame">
      {src ? (
        <img src={src} alt={zh('亮点时刻截图', 'Frame at this highlight')} />
      ) : (
        <div className="highlight-frame__placeholder">
          <ImageOutlinedIcon aria-hidden="true" />
          <span>
            {error
              ? zh('截图暂不可用', 'Frame unavailable')
              : zh('按需加载亮点画面', 'Loading highlight frame')}
          </span>
          {error && (
            <button
              type="button"
              title={error}
              onClick={() => setAttempt((value) => value + 1)}
              className="highlight-frame__retry"
            >
              {zh('重试截图', 'Retry frame')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
