import { useEventCallback } from '@mui/material/utils'
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined'
import VideoGrid from '@/features/video/components/VideoGrid'
import VideoDirectoryFilter from '@/features/video/components/VideoDirectoryFilter'
import VideoDirectoryBreadcrumbs from '@/features/video/components/VideoDirectoryBreadcrumbs'
import HighlightToolbar from '@/features/highlights/components/HighlightToolbar'
import BulkPlaybackMenu from '@/features/playback/components/BulkPlaybackMenu'
import Pagination from '@/shared/ui/Pagination'
import WaterfallLoader from '@/shared/ui/WaterfallLoader'
import { useStore, videoSelectionKey } from '@/store'
import { configFlag } from '@/utils/config'
import {
  ActiveFilters,
  CatalogSegments,
  FilterButton,
  FilterSection,
  LibraryUpdatedAt,
  SelectionControls,
} from '@/features/ltx/shell/LtxToolbar'
import { zh } from '@/utils/i18n'

/** LTX-style video list. Takes the same props as VideoView plus the shell's toolbar handlers. */
export default function LtxVideoView({
  list,
  buildVideoUrl,
  setPage,
  goToLastPage,
  selectedVideoIds,
  toggleSelectVideo,
  onPlayPage,
  onPlayAll,
  bulkActionBusy,
  bulkPlaybackEnabled,
  openPlayer,
  openAlternatePlayer,
  revealFile,
  alternatePlayerLabel,
  setTagPickerFor,
  onOpenScreenshots,
  onOpenScrapeSettings,
  onRenameVideo,
  onDeleteVideo,
  onTagClick,
  onWaterfallModeChange,
  ltxToolbar,
}) {
  const {
    page,
    lastPage,
    totalItems,
    hasPrev,
    hasNext,
    loading,
    randomMode,
    items: videos,
    waterfallMode,
    onLoadMore,
    loadingMore,
    hasMore,
  } = list
  const onOpenFile = useEventCallback((video) => openAlternatePlayer?.(video))
  const onRevealFile = useEventCallback((video) => revealFile?.(video))
  const showDirectoryBar = useStore((state) =>
    configFlag(state.config?.video_show_directory_bar, true)
  )
  const total = randomMode ? videos.length : totalItems
  const { filterItems = [], onClearFilters, onOpenTags } = ltxToolbar

  return (
    <div className="ltx-video-layout">
      <div className="ltx-toolbar sticky-pagination">
        <CatalogSegments total={total} loading={loading} />
        <FilterButton filterItems={filterItems}>
          {(close) => (
            <>
              <FilterSection title={zh('目录', 'Directory')}>
                <VideoDirectoryFilter />
              </FilterSection>
              <FilterSection title={zh('亮点', 'Highlights')}>
                <HighlightToolbar />
              </FilterSection>
              {onOpenTags ? (
                <FilterSection title={zh('标签', 'Tags')}>
                  <button
                    type="button"
                    className="ltx-pill"
                    onClick={() => {
                      close()
                      onOpenTags()
                    }}
                  >
                    <LocalOfferOutlinedIcon sx={{ fontSize: 15 }} />
                    {zh('按标签筛选', 'Filter by tags')}
                  </button>
                </FilterSection>
              ) : null}
            </>
          )}
        </FilterButton>
        <SelectionControls selection={ltxToolbar.selection} />
        <ActiveFilters filterItems={filterItems} onClearFilters={onClearFilters} />
        <div className="ltx-toolbar__end">
          <BulkPlaybackMenu
            label={zh('批量播放', 'Bulk playback')}
            hasItems={Number(totalItems) > 0}
            pageSelectable={videos.some((video) => videoSelectionKey(video))}
            busy={bulkActionBusy}
            bulkPlaybackEnabled={bulkPlaybackEnabled}
            onPlayPage={onPlayPage}
            onPlayAll={onPlayAll}
          />
          <LibraryUpdatedAt />
        </div>
      </div>
      {loading ? (
        <div className="ltx-empty">{zh('加载中…', 'Loading...')}</div>
      ) : videos.length ? (
        <VideoGrid
          className="ltx-video-grid"
          videos={videos}
          selectedIds={selectedVideoIds}
          onToggleSelect={toggleSelectVideo}
          onPlay={openPlayer}
          onOpenFile={onOpenFile}
          onRevealFile={onRevealFile}
          openFileLabel={alternatePlayerLabel}
          onOpenTagPicker={setTagPickerFor}
          onOpenScreenshots={onOpenScreenshots}
          onOpenScrapeSettings={onOpenScrapeSettings}
          onRenameVideo={onRenameVideo}
          onDeleteVideo={onDeleteVideo}
          onTagClick={onTagClick}
        />
      ) : (
        <div className="ltx-empty">{zh('暂无视频', 'No videos')}</div>
      )}
      <WaterfallLoader
        enabled={waterfallMode && !randomMode && !loading}
        hasMore={hasMore}
        loading={loadingMore}
        onLoadMore={onLoadMore}
      />
      <div className="ltx-bottom-pagination">
        <Pagination
          page={randomMode ? 1 : page}
          lastPage={randomMode ? 1 : lastPage}
          totalItems={total}
          hasPrev={!randomMode && hasPrev}
          hasNext={!randomMode && hasNext}
          loading={loading}
          buildPageUrl={({ page: target }) => buildVideoUrl({ page: target, random: false })}
          onFirst={() => setPage(1)}
          onPrev={() => hasPrev && setPage(page - 1)}
          onGoToPage={setPage}
          onNext={() => hasNext && setPage(page + 1)}
          onLast={goToLastPage}
          waterfallMode={waterfallMode}
          onWaterfallModeChange={onWaterfallModeChange}
        />
      </div>
      {showDirectoryBar && <VideoDirectoryBreadcrumbs />}
    </div>
  )
}
