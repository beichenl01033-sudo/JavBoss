import { useRef, useState } from 'react'
import { Divider, Menu, MenuItem, Popover } from '@mui/material'
import { useEventCallback } from '@mui/material/utils'
import SwapVertIcon from '@mui/icons-material/SwapVert'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import LibraryAddCheckOutlinedIcon from '@mui/icons-material/LibraryAddCheckOutlined'
import DoneAllRoundedIcon from '@mui/icons-material/DoneAllRounded'
import RemoveDoneRoundedIcon from '@mui/icons-material/RemoveDoneRounded'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import { useStore } from '@/store'
import JavGrid from '@/features/jav/components/JavGrid'
import JavIdolSidebar from '@/features/jav/components/JavIdolSidebar'
import JavTagFilter from '@/features/jav/components/JavTagFilter'
import FavoriteRatingFilter from '@/features/favorites/components/FavoriteRatingFilter'
import VideoDirectoryFilter from '@/features/video/components/VideoDirectoryFilter'
import HighlightToolbar from '@/features/highlights/components/HighlightToolbar'
import BulkPlaybackMenu from '@/features/playback/components/BulkPlaybackMenu'
import { FilterChip } from '@/app/layout/TopBar'
import Pagination from '@/shared/ui/Pagination'
import WaterfallLoader from '@/shared/ui/WaterfallLoader'
import { JAV_SORT_OPTIONS, findSortOption, reverseSortValue, sortLabelParts } from '@/constants/jav'
import { normalizeLtxCatalog } from '@/features/ltx/filters'
import { zh } from '@/utils/i18n'

const CATALOG_SEGMENTS = [
  ['', zh('全部', 'All')],
  ['confirmed', zh('已确认', 'Confirmed')],
  ['pending', zh('待确认', 'Pending')],
  ['not_found', zh('未收录', 'Not listed')],
]

function SortText({ option, value }) {
  const parts = sortLabelParts(option, value, zh)
  return (
    <span className="truncate">
      {parts.label}
      <span className="ltx-muted">
        {parts.separator}
        {parts.direction}
      </span>
    </span>
  )
}

function FilterPanel({ toolbar, onClose }) {
  const {
    filterItems = [],
    hasActiveControlFilter,
    onClearFilters,
    onOpenFilterEditor,
    onApplyJavTags,
    favoriteRating,
  } = toolbar
  const ratingPinned = filterItems.some((item) => item.key === 'jav-favorite-rating' && item.pinned)
  return (
    <div className="ltx-filter-panel" role="group" aria-label={zh('筛选条件', 'Filters')}>
      <section>
        <h3>{zh('目录', 'Directory')}</h3>
        <div className="ltx-filter-panel__controls">
          <VideoDirectoryFilter />
        </div>
      </section>
      <section>
        <h3>{zh('亮点', 'Highlights')}</h3>
        <div className="ltx-filter-panel__controls">
          <HighlightToolbar />
        </div>
      </section>
      <section>
        <h3>{zh('喜爱度与标签', 'Rating and tags')}</h3>
        <div className="ltx-filter-panel__controls">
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
                onClose()
                onOpenFilterEditor()
              }}
            >
              <EditRoundedIcon sx={{ fontSize: 15 }} />
              {zh('更多条件', 'More filters')}
            </button>
          ) : null}
        </div>
      </section>
      {filterItems.length > 0 || hasActiveControlFilter ? (
        <section>
          <h3>{zh('当前条件', 'Active filters')}</h3>
          <div
            className="ltx-filter-panel__controls"
            aria-label={zh('当前筛选条件', 'Active filters')}
          >
            {filterItems.map((item) => (
              <FilterChip
                key={item.key}
                label={item.label}
                onRemove={item.onRemove}
                pinned={item.pinned}
                onTogglePin={item.onTogglePin}
              />
            ))}
            <button type="button" className="ltx-pill" onClick={onClearFilters}>
              {zh('清空', 'Clear')}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  )
}

function SelectionControls({ selection }) {
  const anchorRef = useRef(null)
  const [open, setOpen] = useState(false)
  const count = Number(selection.count) || 0
  const run = (action) => () => {
    setOpen(false)
    action?.()
  }
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`ltx-pill ${count ? 'ltx-pill--active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={zh('多选菜单', 'Selection menu')}
        disabled={selection.busy}
        onClick={() => setOpen(true)}
      >
        <LibraryAddCheckOutlinedIcon sx={{ fontSize: 15 }} />
        {count ? zh(`已选 ${count} 项`, `${count} selected`) : zh('多选', 'Select')}
      </button>
      <Menu
        open={open}
        anchorEl={anchorRef.current}
        onClose={() => setOpen(false)}
        disableScrollLock
        slotProps={{ list: { dense: true, 'aria-label': zh('多选菜单', 'Selection menu') } }}
      >
        <MenuItem disabled={!selection.pageAvailable} onClick={run(selection.onSelectPage)}>
          <DoneAllRoundedIcon sx={{ fontSize: 18, mr: 1 }} />
          {zh('选中本页面', 'Select this page')}
        </MenuItem>
        <MenuItem disabled={!selection.pageAvailable} onClick={run(selection.onDeselectPage)}>
          <RemoveDoneRoundedIcon sx={{ fontSize: 18, mr: 1 }} />
          {zh('取消本页面', 'Deselect this page')}
        </MenuItem>
        <Divider />
        <MenuItem disabled={!selection.allAvailable} onClick={run(selection.onSelectAll)}>
          <DoneAllRoundedIcon sx={{ fontSize: 18, mr: 1 }} />
          {zh('选中全部页面', 'Select all pages')}
        </MenuItem>
        <MenuItem disabled={!selection.allAvailable} onClick={run(selection.onDeselectAll)}>
          <RemoveDoneRoundedIcon sx={{ fontSize: 18, mr: 1 }} />
          {zh('取消全部页面', 'Deselect all pages')}
        </MenuItem>
      </Menu>
      {count ? (
        <>
          <button
            type="button"
            className="ltx-pill ltx-pill--primary"
            onClick={selection.onOpenOps}
            aria-label={zh('多选操作', 'Selection actions')}
          >
            {zh('操作', 'Actions')}
          </button>
          <button type="button" className="ltx-pill" onClick={selection.onClear}>
            {zh('清空', 'Clear')}
          </button>
        </>
      ) : null}
    </>
  )
}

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
  const ltxCatalog = useStore((state) => normalizeLtxCatalog(state.ltxCatalog))
  const [filterAnchor, setFilterAnchor] = useState(null)
  const [sortAnchor, setSortAnchor] = useState(null)
  const playFromCard = useEventCallback((video, item) => cardActions.onPlay?.(video, item, items))
  const currentOption = findSortOption(JAV_SORT_OPTIONS, javResolvedSort) || JAV_SORT_OPTIONS[0]
  const total = randomMode ? items.length : totalItems
  const filterCount = (ltxToolbar.filterItems || []).length
  const pagination = (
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
  )

  return (
    <div className="jav-list-layout ltx-jav-layout">
      <JavIdolSidebar buildJavUrl={buildJavListUrl} />
      <div className="jav-list-content ltx-jav-content min-w-0">
        <div className="ltx-toolbar sticky-pagination">
          <div className="ltx-segments" role="group" aria-label={zh('新站收录', 'LTX catalogue')}>
            {CATALOG_SEGMENTS.map(([value, label]) => {
              const active = ltxCatalog === value
              return (
                <button
                  key={value || 'all'}
                  type="button"
                  aria-pressed={active}
                  className={`ltx-segment ${active ? 'ltx-segment--active' : ''}`}
                  onClick={() => {
                    if (!active) useStore.getState().setLtxFilters({ ltxCatalog: value })
                  }}
                >
                  {label}
                  {active && !loading ? <span className="ltx-segment__count">{total}</span> : null}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className={`ltx-pill ${filterCount ? 'ltx-pill--active' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={Boolean(filterAnchor)}
            onClick={(event) => setFilterAnchor(event.currentTarget)}
          >
            <TuneRoundedIcon sx={{ fontSize: 15 }} />
            {zh('筛选', 'Filter')}
            {filterCount ? <span className="ltx-pill__badge">{filterCount}</span> : null}
          </button>
          <Popover
            open={Boolean(filterAnchor)}
            anchorEl={filterAnchor}
            onClose={() => setFilterAnchor(null)}
            disableScrollLock
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            transformOrigin={{ vertical: 'top', horizontal: 'left' }}
            slotProps={{ paper: { className: 'ltx-filter-popover' } }}
          >
            <FilterPanel toolbar={ltxToolbar} onClose={() => setFilterAnchor(null)} />
          </Popover>
          <SelectionControls selection={ltxToolbar.selection} />
          <div className="ltx-toolbar__end">
            {!randomMode ? (
              <button
                type="button"
                className="ltx-pill"
                aria-haspopup="dialog"
                aria-expanded={Boolean(sortAnchor)}
                aria-label={zh('修改当前 JAV 排序方式', 'Change current JAV sort')}
                onClick={(event) => setSortAnchor(event.currentTarget)}
              >
                <SwapVertIcon sx={{ fontSize: 15 }} />
                <SortText option={currentOption} value={javResolvedSort} />
              </button>
            ) : null}
            <Popover
              open={Boolean(sortAnchor)}
              anchorEl={sortAnchor}
              onClose={() => setSortAnchor(null)}
              disableScrollLock
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            >
              <div className="pagination-sort-menu">
                {javSortSource === 'temporary' ? (
                  <button
                    type="button"
                    className="pagination-sort-option w-full px-3 py-2 text-left text-xs"
                    onClick={() => {
                      setSortAnchor(null)
                      setJavTempSort?.('')
                    }}
                  >
                    {zh('恢复自动排序', 'Restore automatic sort')}
                  </button>
                ) : null}
                {JAV_SORT_OPTIONS.map((option) => {
                  const active = Boolean(findSortOption([option], javResolvedSort))
                  const value = active ? javResolvedSort : option.defaultValue
                  return (
                    <div
                      key={option.base}
                      className={`pagination-sort-row ${active ? 'ltx-sort-row--active' : ''}`}
                    >
                      <button
                        type="button"
                        className="pagination-sort-option"
                        onClick={() => {
                          setSortAnchor(null)
                          setJavTempSort?.(value)
                        }}
                      >
                        <SortText option={option} value={value} />
                      </button>
                      <button
                        type="button"
                        className="pagination-sort-reverse"
                        title={zh('反转排序', 'Reverse sort')}
                        aria-label={zh(
                          `反转${option.label[0]}排序`,
                          `Reverse ${option.label[1]} sort`
                        )}
                        onClick={() => {
                          setSortAnchor(null)
                          setJavTempSort?.(reverseSortValue([option], value, option.defaultValue))
                        }}
                      >
                        <SwapVertIcon fontSize="inherit" />
                      </button>
                    </div>
                  )
                })}
              </div>
            </Popover>
            <BulkPlaybackMenu
              label={zh('批量播放', 'Bulk playback')}
              hasItems={Number(total) > 0}
              pageSelectable={items.some((item) => Number(item?.id) > 0)}
              busy={busy || loading}
              bulkPlaybackEnabled={bulkPlaybackEnabled}
              onPlayPage={playPage}
              onPlayAll={playAll}
            />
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
        <div className="ltx-bottom-pagination">{pagination}</div>
      </div>
    </div>
  )
}
