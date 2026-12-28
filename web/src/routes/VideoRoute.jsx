import { useStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import { useCallback } from 'react'
import { useEventCallback } from '@mui/material/utils'
import VideoView from '@/features/video/components/VideoView'
import LtxVideoView from '@/features/ltx/shell/LtxVideoView'

export default function VideoRoute({
  list,
  buildVideoUrl,
  handlePlayVideoPage,
  handlePlayAllVideos,
  videoBulkActionBusy,
  selectionPlaying,
  bulkPlaybackEnabled,
  handlePlayVideoQueue,
  containerMode,
  alternatePlayer,
  handleOpenAlternatePlayer,
  desktopIntegrationEnabled,
  handleRevealVideoFile,
  alternatePlayerLabel,
  openTagEditor,
  openVideoScreenshots,
  handleOpenScrapeSettings,
  handleRenameVideo,
  handleDeleteVideo,
  handleVideoTagClick,
  onWaterfallModeChange,
  ltxToolbar,
}) {
  const { page, lastPage, setPage } = list
  const { sortOrder, videoTempSort, setVideoTempSort, selectedVideoIds, toggleSelectVideo } =
    useStore(
      useShallow((state) => ({
        sortOrder: state.sortOrder,
        videoTempSort: state.videoTempSort,
        setVideoTempSort: state.setVideoTempSort,
        selectedVideoIds: state.selectedVideoIds,
        toggleSelectVideo: state.toggleSelectVideo,
      }))
    )
  // Playing from a card queues the visible videos after it. A stable callback keeps
  // memoized cards from rerendering when the list grows.
  const openPlayer = useEventCallback((video) => handlePlayVideoQueue(list.items || [], video))
  const navigateVideoPage = useCallback(
    (targetPage) => {
      if (!targetPage || targetPage === page) return
      setPage(targetPage)
    },
    [page, setPage]
  )
  // The LTX shell supplies toolbar handlers only while that style is active.
  const View = ltxToolbar ? LtxVideoView : VideoView
  return (
    <View
      ltxToolbar={ltxToolbar}
      list={list}
      videoTempSort={videoTempSort}
      videoGlobalSort={sortOrder}
      buildVideoUrl={buildVideoUrl}
      setPage={navigateVideoPage}
      setVideoTempSort={setVideoTempSort}
      goToLastPage={() => navigateVideoPage(lastPage)}
      selectedVideoIds={selectedVideoIds}
      toggleSelectVideo={toggleSelectVideo}
      onPlayPage={handlePlayVideoPage}
      onPlayAll={handlePlayAllVideos}
      bulkActionBusy={videoBulkActionBusy || selectionPlaying}
      bulkPlaybackEnabled={bulkPlaybackEnabled}
      openPlayer={openPlayer}
      openAlternatePlayer={containerMode || alternatePlayer ? handleOpenAlternatePlayer : null}
      revealFile={containerMode || desktopIntegrationEnabled ? handleRevealVideoFile : null}
      alternatePlayerLabel={alternatePlayerLabel}
      setTagPickerFor={openTagEditor}
      onOpenScreenshots={openVideoScreenshots}
      onOpenScrapeSettings={handleOpenScrapeSettings}
      onRenameVideo={handleRenameVideo}
      onDeleteVideo={handleDeleteVideo}
      onTagClick={handleVideoTagClick}
      onWaterfallModeChange={onWaterfallModeChange}
    />
  )
}
