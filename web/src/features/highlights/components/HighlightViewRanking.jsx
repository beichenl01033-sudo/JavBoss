import { useCallback, useEffect, useRef, useState } from 'react'
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded'
import HighlightThumbnail from '@/features/highlights/components/HighlightThumbnail'
import { fetchHighlightViews } from '@/features/highlights/api'
import { formatHighlightTime, formatHighlightViews } from '@/features/highlights/model'
import { getErrorMessage } from '@/utils/errors'
import { zh } from '@/utils/i18n'

const ORDERS = [
  ['most', zh('看得最多', 'Most viewed')],
  ['least', zh('看得最少', 'Least viewed')],
  ['never', zh('从没看过', 'Never viewed')],
]
const PAGE_SIZE = 24

/**
 * Every highlight in the library ranked by how often it was watched. The
 * ranking ignores the library's current filter scope.
 */
export default function HighlightViewRanking({ enabled, busy, onPlay, queue, scrollRoot }) {
  const [order, setOrder] = useState('most')
  const [state, setState] = useState({ items: [], total: 0, summary: null })
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const request = useRef(null)
  const loaded = useRef(0)

  const load = useCallback(
    async (append) => {
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      setStatus(append ? 'more' : 'loading')
      setError('')
      try {
        const offset = append ? loaded.current : 0
        const page = await fetchHighlightViews({
          order,
          limit: PAGE_SIZE,
          offset,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        setState((current) => {
          const items = append ? [...current.items, ...page.items] : page.items
          loaded.current = items.length
          return { items, total: page.total, summary: page.summary }
        })
        setStatus('idle')
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(getErrorMessage(err))
          setStatus('idle')
        }
      }
    },
    [order]
  )

  // Reload from the start whenever the order changes.
  useEffect(() => {
    void load(false)
    return () => request.current?.abort()
  }, [load])

  const { summary, items, total } = state
  return (
    <div className="highlight-ranking">
      <div className="highlight-ranking__bar">
        <div
          role="group"
          aria-label={zh('排行方式', 'Ranking order')}
          className="highlight-ranking__orders"
        >
          {ORDERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={order === value}
              className="highlight-ranking__order"
              onClick={() => setOrder(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {summary ? (
          <p className="highlight-ranking__summary">
            {zh(
              `一共看了 ${summary.total_views} 次 · 看过 ${summary.viewed_highlights} / ${summary.total_highlights} 个亮点 · 统计整个片库，不受当前筛选影响`,
              `${summary.total_views} views · ${summary.viewed_highlights} of ${summary.total_highlights} highlights viewed · Whole library, ignoring the current filter`
            )}
          </p>
        ) : null}
      </div>
      {error ? (
        <div role="alert" className="highlight-library__notice">
          {error}{' '}
          <button
            type="button"
            className="highlight-library__text-button"
            onClick={() => load(false)}
          >
            {zh('重新加载', 'Try again')}
          </button>
        </div>
      ) : null}
      {status === 'loading' ? (
        <div role="status" className="highlight-library__empty">
          {zh('正在统计…', 'Counting…')}
        </div>
      ) : !items.length && !error ? (
        <div className="highlight-library__empty">
          <p>
            {order === 'never'
              ? zh('所有亮点都看过了。', 'Every highlight has been viewed.')
              : zh(
                  '还没有观看记录。亮点播放满 5 秒算看过一次。',
                  'No views yet. A highlight counts once it plays for 5 seconds.'
                )}
          </p>
        </div>
      ) : (
        <div className="highlight-library__grid">
          {items.map((item, index) => {
            const name =
              item.video.filename || zh(`视频 ${item.video.id}`, `Video ${item.video.id}`)
            return (
              <article className="highlight-moment" key={`${item.video.id}:${item.time}`}>
                <div className="highlight-moment__visual">
                  <HighlightThumbnail
                    video={item.video}
                    time={item.time}
                    queue={queue}
                    scrollRoot={scrollRoot}
                  />
                  <button
                    type="button"
                    className="highlight-moment__play"
                    disabled={!enabled || busy}
                    onClick={() => onPlay(item.video, item.time)}
                    aria-label={zh(
                      `播放 ${name} 的亮点 ${formatHighlightTime(item.time)}`,
                      `Play ${name} at ${formatHighlightTime(item.time)}`
                    )}
                  >
                    <PlayArrowRoundedIcon />
                  </button>
                  {order !== 'never' ? (
                    <span className="highlight-moment__number">{index + 1}</span>
                  ) : null}
                  <span className="highlight-moment__time">{formatHighlightTime(item.time)}</span>
                </div>
                <div className="highlight-moment__caption highlight-moment__caption--stacked">
                  <h4 title={item.label}>
                    {item.label || zh(`亮点 ${item.number}`, `Highlight ${item.number}`)}
                  </h4>
                  <p className="highlight-moment__meta" title={name}>
                    {name}
                  </p>
                  <p className="highlight-moment__views">{formatHighlightViews(item, zh)}</p>
                </div>
              </article>
            )
          })}
        </div>
      )}
      {items.length < total && status !== 'loading' ? (
        <div className="highlight-ranking__more">
          <button
            type="button"
            className="highlight-library__secondary"
            disabled={status === 'more'}
            onClick={() => load(true)}
          >
            {status === 'more'
              ? zh('加载中…', 'Loading…')
              : zh(
                  `加载更多（还有 ${total - items.length} 个）`,
                  `Load more (${total - items.length} left)`
                )}
          </button>
        </div>
      ) : null}
    </div>
  )
}
