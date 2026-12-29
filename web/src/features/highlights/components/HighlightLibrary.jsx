import { useEffect, useMemo, useRef, useState } from 'react'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded'
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import GridViewRoundedIcon from '@mui/icons-material/GridViewRounded'
import AppModal from '@/shared/ui/AppModal'
import WaterfallLoader from '@/shared/ui/WaterfallLoader'
import HighlightModal from '@/features/highlights/components/HighlightModal'
import HighlightThumbnail from '@/features/highlights/components/HighlightThumbnail'
import HighlightViewRanking from '@/features/highlights/components/HighlightViewRanking'
import { playHighlights } from '@/features/highlights/api'
import { fetchVideos } from '@/features/video/api'
import { fetchJavs } from '@/features/jav/api'
import {
  collectHighlightVideos,
  formatHighlightTime,
  formatHighlightViews,
  highlightViewsByTime,
} from '@/features/highlights/model'
import { highlightQueueStart } from '@/features/highlights/library'
import useHighlightLibrary from '@/query/useHighlightLibrary'
import { createHighlightThumbnailQueue } from '@/features/highlights/thumbnailQueue'
import { getVideoDisplayName } from '@/utils/display'
import { getErrorMessage } from '@/utils/errors'
import { zh } from '@/utils/i18n'
import '@/features/highlights/highlightLibrary.css'

export default function HighlightLibrary({ snapshot, enabled, onClose }) {
  const { data, loading, refreshing, loadingMore, error, moreError, refresh, loadMore } =
    useHighlightLibrary(snapshot)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [seconds, setSeconds] = useState(30)
  const [lead, setLead] = useState(0)
  const [managing, setManaging] = useState(null)
  const [view, setView] = useState('videos')
  const scrollRoot = useRef(null)
  const action = useRef(null)
  const queue = useMemo(() => createHighlightThumbnailQueue(), [])
  const fetcher = snapshot.jav ? fetchJavs : fetchVideos
  const markCount = data.groups.reduce((count, group) => count + (group.doc?.items.length || 0), 0)

  useEffect(() => () => action.current?.abort(), [])

  const play = async (video, time, continuous = false, layout = '') => {
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setNotice('')
    try {
      let videos = video ? [{ ...video, highlight_time: time }] : []
      let startIndex = 0
      if (continuous) {
        videos = await collectHighlightVideos({ ...snapshot, fetcher, signal: controller.signal })
        if (controller.signal.aborted) return
        if (!videos.length)
          throw new Error(zh('当前范围没有亮点。', 'No highlights in this scope.'))
        if (video) {
          const start = highlightQueueStart(videos, video, time)
          if (!start)
            throw new Error(
              zh('视频已不在当前范围，请刷新。', 'Video left this scope. Refresh to retry.')
            )
          videos = start.videos
          startIndex = start.startIndex
        }
        if (
          videos.length > 100 &&
          !window.confirm(
            zh(
              `将加载 ${videos.length} 个视频的亮点，继续吗？`,
              `Load highlights from ${videos.length} videos?`
            )
          )
        )
          return
      }
      const result = await playHighlights(videos, {
        startIndex,
        previewSeconds: continuous ? seconds : 0,
        leadSeconds: lead,
        layout,
        signal: controller.signal,
      })
      if (!controller.signal.aborted && layout === 'grid')
        setNotice(
          zh(
            `已在 ${result.tiles} 个窗口的四宫格中打开 ${result.count} 条亮点。鼠标停在哪块就只听哪块，停在正中心或移出区域恢复全部声音；空格全部暂停，←/→ 全部上一个/下一个，F 或双击放大，Esc 关闭。`,
            `Opened ${result.count} highlights in a ${result.tiles}-window grid. Sound follows the pointer; rest on the centre or leave the grid to hear all. Space pauses all, ←/→ steps all back/forward, F or double-click zooms, Esc closes.`
          )
        )
      else if (!controller.signal.aborted)
        setNotice(
          zh(
            `已在 MPV 中打开${continuous ? ` ${result.count} 条亮点的队列` : '选中的亮点'}。`,
            continuous
              ? `Opened a queue of ${result.count} highlights in MPV.`
              : 'Opened the selected highlight in MPV.'
          )
        )
    } catch (err) {
      if (!controller.signal.aborted) setNotice(getErrorMessage(err))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <AppModal
      ariaLabel={zh('亮点库', 'Highlight library')}
      onClose={onClose}
      zIndex={1400}
      backdropBlur="6px"
      contentClassName="highlight-library"
    >
      <header className="highlight-library__header">
        <div className="highlight-library__heading">
          <span className="highlight-library__emblem">
            <AutoAwesomeOutlinedIcon />
          </span>
          <div>
            <h2>{zh('亮点库', 'Highlight library')}</h2>
            <p>{zh('找到值得再看一次的瞬间', 'Moments worth coming back to')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="highlight-library__icon"
          aria-label={zh('关闭亮点库', 'Close highlight library')}
        >
          <CloseRoundedIcon />
        </button>
      </header>
      <div className="highlight-library__scope">
        <div
          role="group"
          aria-label={zh('浏览方式', 'Browse by')}
          className="highlight-library__views"
        >
          <button type="button" aria-pressed={view === 'videos'} onClick={() => setView('videos')}>
            {zh('按视频', 'By video')}
          </button>
          <button
            type="button"
            aria-pressed={view === 'ranking'}
            onClick={() => setView('ranking')}
          >
            {zh('观看排行', 'Most viewed')}
          </button>
        </div>
        <span className="highlight-library__scope-badge">
          {zh('当前筛选范围', 'Current filter scope')}
        </span>
        <span>{snapshot.scopeLabel}</span>
        <span>
          {zh(
            '仅展示有亮点的视频 · 关闭后返回原位置',
            'Marked videos only · Close to return to your place'
          )}
        </span>
      </div>
      <div className="highlight-library__toolbar">
        <div className="highlight-library__playback-options">
          <label>
            {zh('连播时长', 'Auto-advance')}
            <select
              value={seconds}
              disabled={busy}
              onChange={(event) => setSeconds(Number(event.target.value))}
            >
              <option value={0}>{zh('手动切换', 'Manual')}</option>
              {[15, 30, 60, 120].map((value) => (
                <option key={value} value={value}>
                  {value}
                  {zh(' 秒', ' sec')}
                </option>
              ))}
            </select>
          </label>
          <label>
            {zh('提前起播', 'Lead-in')}
            <select
              value={lead}
              disabled={busy}
              onChange={(event) => setLead(Number(event.target.value))}
            >
              {[0, 3, 5, 10].map((value) => (
                <option key={value} value={value}>
                  {value}
                  {zh(' 秒', ' sec')}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="highlight-library__actions">
          <button
            type="button"
            disabled={loading || refreshing || busy}
            className="highlight-library__secondary"
            onClick={refresh}
          >
            <RefreshRoundedIcon fontSize="small" />{' '}
            {refreshing ? zh('刷新中…', 'Refreshing…') : zh('刷新', 'Refresh')}
          </button>
          <button
            type="button"
            className="highlight-library__primary"
            disabled={!enabled || loading || refreshing || busy || !data.total || Boolean(error)}
            onClick={() => play(null, null, true)}
          >
            <PlayArrowRoundedIcon fontSize="small" />
            {busy ? zh('正在打开…', 'Opening…') : zh('连播当前范围', 'Play this scope')}
          </button>
          <button
            type="button"
            className="highlight-library__primary"
            disabled={!enabled || loading || refreshing || busy || !data.total || Boolean(error)}
            title={zh(
              '把当前范围的亮点轮流分到四个窗口，同时播放',
              'Deal this scope out to four windows that play at once'
            )}
            onClick={() => play(null, null, true, 'grid')}
          >
            <GridViewRoundedIcon fontSize="small" />
            {zh('四宫格连播', 'Play in grid')}
          </button>
        </div>
      </div>
      <div
        ref={scrollRoot}
        className="highlight-library__body"
        aria-busy={loading || refreshing || loadingMore}
      >
        {notice && (
          <p role="status" className="highlight-library__notice">
            {notice}
          </p>
        )}
        {!enabled && (
          <p className="highlight-library__notice">
            {zh(
              '可以浏览亮点；当前模式不支持 MPV 播放。',
              'Browse highlights here. MPV playback is unavailable in this mode.'
            )}
          </p>
        )}
        {view === 'ranking' ? (
          <HighlightViewRanking
            enabled={enabled}
            busy={busy}
            onPlay={(video, time) => play(video, time)}
            queue={queue}
            scrollRoot={scrollRoot}
          />
        ) : loading ? (
          <div role="status" className="highlight-library__empty">
            {zh('正在整理亮点…', 'Loading highlights…')}
          </div>
        ) : error && !data.groups.length ? (
          <div role="alert" className="highlight-library__empty">
            <p>{error}</p>
            <button type="button" onClick={refresh}>
              {zh('重新加载', 'Try again')}
            </button>
          </div>
        ) : !data.total ? (
          <div className="highlight-library__empty">
            <AutoAwesomeOutlinedIcon />
            <h3>{zh('这个范围还没有亮点', 'No highlights in this scope yet')}</h3>
            <p>
              {zh(
                '播放视频时在 MPV 中添加亮点，或者关闭后调整目录和筛选条件。',
                'Add marks in MPV, or close this panel and adjust your filters.'
              )}
            </p>
          </div>
        ) : (
          data.groups.map((group) => (
            <section key={group.video.id} className="highlight-library__group">
              <div className="highlight-library__group-heading">
                <div className="highlight-library__video-info">
                  <div className="highlight-library__video-title">
                    {group.video.jav?.code && (
                      <span className="highlight-library__code">{group.video.jav.code}</span>
                    )}
                    <h3 title={getVideoDisplayName(group.video)}>
                      {getVideoDisplayName(group.video)}
                    </h3>
                  </div>
                  <p>
                    {group.doc
                      ? zh(
                          `${group.doc.items.length} 个亮点`,
                          `${group.doc.items.length} highlights`
                        )
                      : zh('亮点读取失败', 'Could not load highlights')}
                    {group.video.directory?.path ? ` · ${group.video.directory.path}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  className="highlight-library__text-button"
                  onClick={() => setManaging([group.video])}
                >
                  {zh('管理标记', 'Manage marks')}
                </button>
              </div>
              {group.error ? (
                <p role="alert" className="highlight-library__notice">
                  {getErrorMessage(group.error)}
                </p>
              ) : !group.doc.items.length ? (
                <p className="highlight-library__notice">
                  {zh(
                    '亮点已移除，刷新后更新列表。',
                    'Marks were removed. Refresh to update the list.'
                  )}
                </p>
              ) : (
                <div className="highlight-library__grid">
                  {group.doc.items.map((item, index) => (
                    <article
                      className="highlight-moment"
                      key={`${group.video.location_id || 0}:${item.time}:${index}`}
                    >
                      <div className="highlight-moment__visual">
                        <HighlightThumbnail
                          video={group.video}
                          time={item.time}
                          queue={queue}
                          scrollRoot={scrollRoot}
                        />
                        <button
                          type="button"
                          className="highlight-moment__play"
                          disabled={!enabled || busy}
                          onClick={() => play(group.video, item.time)}
                          aria-label={zh(
                            `播放 ${getVideoDisplayName(group.video)} 的亮点 ${formatHighlightTime(item.time)}`,
                            `Play ${getVideoDisplayName(group.video)} at ${formatHighlightTime(item.time)}`
                          )}
                        >
                          <PlayArrowRoundedIcon />
                        </button>
                        <span className="highlight-moment__number">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="highlight-moment__time">
                          {formatHighlightTime(item.time)}
                        </span>
                      </div>
                      <div className="highlight-moment__caption">
                        <div className="min-w-0">
                          <h4 title={item.label}>
                            {item.label || zh(`亮点 ${index + 1}`, `Highlight ${index + 1}`)}
                          </h4>
                          <p className="highlight-moment__views">
                            {formatHighlightViews(
                              highlightViewsByTime(group.doc).get(Number(item.time)),
                              zh
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!enabled || busy}
                          className="highlight-library__text-button"
                          onClick={() => play(group.video, item.time, true)}
                        >
                          {zh('从这里连播', 'Play from here')} <span aria-hidden="true">↗</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          ))
        )}
        {view === 'videos' && !loading && error && data.groups.length > 0 && (
          <div role="alert" className="highlight-library__notice">
            {error}{' '}
            <button
              type="button"
              className="highlight-library__text-button"
              disabled={refreshing}
              onClick={refresh}
            >
              {zh('重新加载', 'Try again')}
            </button>
          </div>
        )}
        {view === 'videos' && !loading && moreError && (
          <div role="alert" className="highlight-library__load-error">
            <p>
              {zh(
                '后续内容加载失败，已加载的亮点仍可浏览。',
                'Could not load more. Your loaded highlights are still available.'
              )}
            </p>
            <p>{moreError}</p>
            <button type="button" className="highlight-library__secondary" onClick={loadMore}>
              {zh('重试加载', 'Retry loading')}
            </button>
          </div>
        )}
        <WaterfallLoader
          enabled={
            view === 'videos' && !loading && !refreshing && !error && !moreError && data.total > 0
          }
          hasMore={data.hasMore}
          loading={loadingMore}
          onLoadMore={loadMore}
          rootRef={scrollRoot}
          rootMargin="240px 0px"
        />
      </div>
      <footer className="highlight-library__footer">
        <span>
          {loading
            ? zh('加载中…', 'Loading…')
            : zh(
                `已加载 ${data.groups.length} 个视频 · ${markCount} 个亮点`,
                `${data.groups.length} videos · ${markCount} highlights loaded`
              )}
          <small>
            {zh(
              '截图按需生成并缓存，不修改原视频',
              'Frames are cached on demand; source videos stay unchanged'
            )}
          </small>
        </span>
        <span className="highlight-library__scroll-hint">
          {loadingMore
            ? zh('正在加载更多…', 'Loading more…')
            : data.hasMore
              ? zh('向下滚动，自动加载更多', 'Scroll down to load more')
              : !loading && data.total > 0
                ? zh('已到底部', 'End of list')
                : ''}
        </span>
      </footer>
      {managing && <HighlightModal videos={managing} onClose={() => setManaging(null)} />}
    </AppModal>
  )
}
