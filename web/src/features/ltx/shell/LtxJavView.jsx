import { useEventCallback } from '@mui/material/utils'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import JavGrid from '@/features/jav/components/JavGrid'
import JavIdolSidebar from '@/features/jav/components/JavIdolSidebar'
import JavTagFilter from '@/features/jav/components/JavTagFilter'
import FavoriteRatingFilter from '@/features/favorites/components/FavoriteRatingFilter'
import VideoDirectoryFilter from '@/features/video/components/VideoDirectoryFilter'
import HighlightToolbar from '@/features/highlights/components/HighlightToolbar'
import BulkPlaybackMenu from '@/features/playback/components/BulkPlaybackMenu'
import Pagination from '@/shared/ui/Pagination'
import WaterfallLoader from '@/shared/ui/WaterfallLoader'
import { JAV_SORT_OPTIONS, findSortOption, reverseSortValue, sortLabelParts } from '@/constants/jav'
import {
  CatalogSegments,
  FilterButton,
  FilterSection,
  LibraryUpdatedAt,
  SelectionControls,
  SortMenu,
} from '@/features/ltx/shell/LtxToolbar'
import { zh } from '@/utils/i18n'

const findJavSort = (value) => findSortOption(JAV_SORT_OPTIONS, value)
const javSortParts = (option, value) => sortLabelParts(option, value, zh)
const reverseJavSort = (option, value) => reverseSortValue([option], value, option.defaultValue)

/** LTX-style JAV list: catalogue segments, a filter panel, idol rail and card grid. */
export default function LtxJavView({
  list,
  selection,
  cardActions,
  buildJavUrl,
  buildJavListUrl,
  javResolvedSort,
  javSortSource,
  setJavTempSort,
  bulkPlaybackEnabled,
  javGridColumns,
  javTitleMaxRows,
  javIdolTagMaxRows,
  javTagMaxRows,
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
    items,
    setPage,
    waterfallMode,
    onLoadMore,
    loadingMore,
    hasMore,
  } = list
  const { selectedIds, toggle, playPage, playAll, busy } = selection
  const playFromCard = useEventCallback((video, item) => cardActions.onPlay?.(video, item, items))
  const total = randomMode ? items.length : totalItems
  const {
    filterItems = [],
    hasActiveControlFilter,
    onClearFilters,
    onOpenFilterEditor,
    onApplyJavTags,
    favoriteRating,
  } = ltxToolbar
  const ratingPinned = filterItems.some((item) => item.key === 'jav-favorite-rating' && item.pinned)

  return (
    <div className="jav-list-layout ltx-jav-layout">
      <JavIdolSidebar buildJavUrl={buildJavListUrl} ltx />
      <div className="jav-list-content ltx-jav-content min-w-0">
        <div className="ltx-toolbar sticky-pagination">
          <CatalogSegments total={total} loading={loading} />
          <FilterButton
            filterItems={filterItems}
            hasActiveControlFilter={hasActiveControlFilter}
            onClearFilters={onClearFilters}
          >
            {(close) => (
              <>
                <FilterSection title={zh('目录', 'Directory')}>
                  <VideoDirectoryFilter />
                </FilterSection>
                <FilterSection title={zh('亮点', 'Highlights')}>
                  <HighlightToolbar />
                </FilterSection>
                <FilterSection title={zh('喜爱度与标签', 'Rating and tags')}>
                  <FavoriteRatingFilter
                    disabled={ratingPinned}
                    enabled={favoriteRating.enabled}
                    min={favoriteRating.min}
                    max={favoriteRating.max}
                    onEnabledChange={favoriteRating.onEnabledChange}
                    onRangeChange={favoriteRating.onRangeChange}
                  />
                  <JavTagFilter onApply={onApplyJavTags} />
                  {onOpenFilterEditor ? (
                    <button
                      type="button"
                      className="ltx-pill"
                      onClick={() => {
                        close()
                        onOpenFilterEditor()
                      }}
                    >
                      <EditRoundedIcon sx={{ fontSize: 15 }} />
                      {zh('更多条件', 'More filters')}
                    </button>
                  ) : null}
                </FilterSection>
              </>
            )}
          </FilterButton>
          <SelectionControls selection={ltxToolbar.selection} />
          <div className="ltx-toolbar__end">
            {!randomMode ? (
              <SortMenu
                ariaLabel={zh('修改当前 JAV 排序方式', 'Change current JAV sort')}
                options={JAV_SORT_OPTIONS}
                value={javResolvedSort}
                findOption={findJavSort}
                labelParts={javSortParts}
                reverse={reverseJavSort}
                onSelect={setJavTempSort}
                onRestore={javSortSource === 'temporary' ? () => setJavTempSort?.('') : null}
              />
            ) : null}
            <BulkPlaybackMenu
              label={zh('批量播放', 'Bulk playback')}
              hasItems={Number(total) > 0}
              pageSelectable={items.some((item) => Number(item?.id) > 0)}
              busy={busy || loading}
              bulkPlaybackEnabled={bulkPlaybackEnabled}
              onPlayPage={playPage}
              onPlayAll={playAll}
            />
            <LibraryUpdatedAt />
          </div>
        </div>
        {loading ? (
          <div className="ltx-empty">{zh('加载中…', 'Loading...')}</div>
        ) : (
          <JavGrid
            items={items}
            selectedIds={selectedIds}
            onToggleSelect={toggle}
            selectionDisabled={busy}
            columns={javGridColumns}
            // A fixed column count from display settings wins over the LTX breakpoints.
            gridClassName={javGridColumns > 0 ? '' : 'ltx-jav-grid'}
            titleMaxRows={javTitleMaxRows}
            idolTagMaxRows={javIdolTagMaxRows}
            tagMaxRows={javTagMaxRows}
            {...cardActions}
            onPlay={playFromCard}
          />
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
            buildPageUrl={({ page: target }) => buildJavUrl({ page: target, random: false })}
            onFirst={() => setPage(1)}
            onPrev={() => hasPrev && setPage(page - 1)}
            onGoToPage={setPage}
            onNext={() => hasNext && setPage(page + 1)}
            onLast={() => setPage(lastPage)}
            waterfallMode={waterfallMode}
            onWaterfallModeChange={onWaterfallModeChange}
          />
        </div>
      </div>
    </div>
  )
}
