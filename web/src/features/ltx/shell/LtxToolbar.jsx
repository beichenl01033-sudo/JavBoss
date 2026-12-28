import { useRef, useState } from 'react'
import { Divider, Menu, MenuItem, Popover } from '@mui/material'
import SwapVertIcon from '@mui/icons-material/SwapVert'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import LibraryAddCheckOutlinedIcon from '@mui/icons-material/LibraryAddCheckOutlined'
import DoneAllRoundedIcon from '@mui/icons-material/DoneAllRounded'
import RemoveDoneRoundedIcon from '@mui/icons-material/RemoveDoneRounded'
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded'
import { useStore } from '@/store'
import { FilterChip } from '@/app/layout/TopBar'
import { normalizeLtxCatalog } from '@/features/ltx/filters'
import { zh } from '@/utils/i18n'

const CATALOG_SEGMENTS = [
  ['', zh('全部', 'All')],
  ['confirmed', zh('已确认', 'Confirmed')],
  ['pending', zh('待确认', 'Pending')],
  ['not_found', zh('未收录', 'Not listed')],
]

export function CatalogSegments({ total, loading }) {
  const ltxCatalog = useStore((state) => normalizeLtxCatalog(state.ltxCatalog))
  return (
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
  )
}

function latestScanFinishedAt(directories) {
  return (directories || []).reduce((latest, directory) => {
    const value = Number(directory?.last_scan_summary?.finished_at_unix_ms)
    return Number.isFinite(value) && value > latest ? value : latest
  }, 0)
}

/** "更新于" from the most recent finished directory scan. */
export function LibraryUpdatedAt() {
  const finishedAt = useStore((state) => latestScanFinishedAt(state.directories))
  if (!finishedAt) return null
  const date = new Date(finishedAt)
  const text = new Intl.DateTimeFormat(zh('zh-CN', 'en-US'), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
  return (
    <span className="ltx-updated" title={date.toLocaleString()}>
      <ScheduleRoundedIcon sx={{ fontSize: 14 }} />
      {zh(`更新于 ${text}`, `Updated ${text}`)}
    </span>
  )
}

/** The 筛选 pill and its popover; children are the panel sections. */
export function FilterButton({
  filterItems = [],
  hasActiveControlFilter,
  onClearFilters,
  children,
}) {
  const [anchor, setAnchor] = useState(null)
  const count = filterItems.length
  const close = () => setAnchor(null)
  return (
    <>
      <button
        type="button"
        className={`ltx-pill ${count ? 'ltx-pill--active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <TuneRoundedIcon sx={{ fontSize: 15 }} />
        {zh('筛选', 'Filter')}
        {count ? <span className="ltx-pill__badge">{count}</span> : null}
      </button>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={close}
        disableScrollLock
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{ paper: { className: 'ltx-filter-popover' } }}
      >
        <div className="ltx-filter-panel" role="group" aria-label={zh('筛选条件', 'Filters')}>
          {typeof children === 'function' ? children(close) : children}
          {count > 0 || hasActiveControlFilter ? (
            <FilterSection title={zh('当前条件', 'Active filters')}>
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
            </FilterSection>
          ) : null}
        </div>
      </Popover>
    </>
  )
}

export function FilterSection({ title, children }) {
  return (
    <section>
      <h3>{title}</h3>
      <div className="ltx-filter-panel__controls">{children}</div>
    </section>
  )
}

export function SelectionControls({ selection }) {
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

function SortText({ parts }) {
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

/**
 * Sort pill with the option list. `findOption`, `labelParts` and `reverse` adapt the
 * JAV and video sort helpers, whose signatures differ.
 */
export function SortMenu({
  ariaLabel,
  options,
  value,
  findOption,
  labelParts,
  reverse,
  onSelect,
  onRestore,
}) {
  const [anchor, setAnchor] = useState(null)
  const current = findOption(value) || options[0]
  const choose = (next) => {
    setAnchor(null)
    onSelect?.(next)
  }
  return (
    <>
      <button
        type="button"
        className="ltx-pill"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-label={ariaLabel}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <SwapVertIcon sx={{ fontSize: 15 }} />
        <SortText parts={labelParts(current, value)} />
      </button>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        disableScrollLock
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <div className="pagination-sort-menu">
          {onRestore ? (
            <button
              type="button"
              className="pagination-sort-option w-full px-3 py-2 text-left text-xs"
              onClick={() => {
                setAnchor(null)
                onRestore()
              }}
            >
              {zh('恢复自动排序', 'Restore automatic sort')}
            </button>
          ) : null}
          {options.map((option) => {
            const active = findOption(value)?.base === option.base
            const optionValue = active ? value : option.defaultValue
            return (
              <div
                key={option.base}
                className={`pagination-sort-row ${active ? 'ltx-sort-row--active' : ''}`}
              >
                <button
                  type="button"
                  className="pagination-sort-option"
                  onClick={() => choose(optionValue)}
                >
                  <SortText parts={labelParts(option, optionValue)} />
                </button>
                <button
                  type="button"
                  className="pagination-sort-reverse"
                  title={zh('反转排序', 'Reverse sort')}
                  aria-label={zh(`反转${option.label[0]}排序`, `Reverse ${option.label[1]} sort`)}
                  onClick={() => choose(reverse(option, optionValue))}
                >
                  <SwapVertIcon fontSize="inherit" />
                </button>
              </div>
            )
          })}
        </div>
      </Popover>
    </>
  )
}
