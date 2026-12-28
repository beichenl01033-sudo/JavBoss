import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Menu, MenuItem } from '@mui/material'
import MenuRoundedIcon from '@mui/icons-material/MenuRounded'
import SearchIcon from '@mui/icons-material/Search'
import StarRoundedIcon from '@mui/icons-material/StarRounded'
import WhatshotOutlinedIcon from '@mui/icons-material/WhatshotOutlined'
import NewReleasesOutlinedIcon from '@mui/icons-material/NewReleasesOutlined'
import ShuffleOutlinedIcon from '@mui/icons-material/ShuffleOutlined'
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import FavoriteBorderRoundedIcon from '@mui/icons-material/FavoriteBorderRounded'
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined'
import DisplaySettingsOutlinedIcon from '@mui/icons-material/DisplaySettingsOutlined'
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined'
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined'
import TimerOutlinedIcon from '@mui/icons-material/TimerOutlined'
import ViewSidebarOutlinedIcon from '@mui/icons-material/ViewSidebarOutlined'
import { useStore } from '@/store'
import { useAppTheme } from '@/app/theme/AppThemeProvider'
import { FavoriteGroupMenu } from '@/app/layout/TopBar'
import {
  JAV_SORT_OPTIONS,
  findSortOption,
  resolveJavSort,
  reverseSortValue,
  sortLabelParts,
} from '@/constants/jav'
import {
  VIDEO_SORT_OPTIONS,
  findVideoSortOption,
  reverseVideoSortValue,
  videoSortLabelParts,
} from '@/constants/video'
import useIdolSidebarPreference from '@/features/jav/hooks/useIdolSidebarPreference'
import { SortMenu } from '@/features/ltx/shell/LtxToolbar'
import { normalizeLtxLocal } from '@/features/ltx/filters'
import { zh } from '@/utils/i18n'

const SECTIONS = [
  ['video', zh('视频', 'Videos')],
  ['list', 'JAV'],
  ['idol', zh('女优', 'Idols')],
  ['studio', zh('片商', 'Studios')],
  ['series', zh('系列', 'Series')],
]

const QUICK_SORTS = {
  jav: [
    { value: 'favorite_rating', label: zh('评分', 'Rating'), icon: StarRoundedIcon },
    { value: 'watched', label: zh('热门', 'Popular'), icon: WhatshotOutlinedIcon },
    { value: 'release', label: zh('新作', 'New'), icon: NewReleasesOutlinedIcon },
  ],
  video: [
    { value: 'recent', label: zh('新加入', 'Recent'), icon: NewReleasesOutlinedIcon },
    { value: 'watched', label: zh('热门', 'Popular'), icon: WhatshotOutlinedIcon },
    { value: 'duration', label: zh('时长', 'Duration'), icon: TimerOutlinedIcon },
  ],
}

const STOCK_OPTIONS = [
  ['', zh('全部', 'All')],
  ['with', zh('已入库', 'In stock')],
  ['without', zh('未入库', 'Not in stock')],
]

// The JAV and video sort helpers have different signatures; adapt both to SortMenu.
const SORT_MENUS = {
  jav: {
    ariaLabel: zh('修改当前 JAV 排序方式', 'Change current JAV sort'),
    options: JAV_SORT_OPTIONS,
    findOption: (value) => findSortOption(JAV_SORT_OPTIONS, value),
    labelParts: (option, value) => sortLabelParts(option, value, zh),
    reverse: (option, value) => reverseSortValue([option], value, option.defaultValue),
  },
  video: {
    ariaLabel: zh('修改当前视频排序方式', 'Change current video sort'),
    options: VIDEO_SORT_OPTIONS,
    findOption: findVideoSortOption,
    labelParts: (option, value) => videoSortLabelParts(option, value, zh),
    reverse: (option, value) => reverseVideoSortValue(value, option.defaultValue),
  },
}

function isEditableTarget(target) {
  return (
    target instanceof Element &&
    (target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [contenteditable="true"]')))
  )
}

/**
 * The LTX-style header for the JAV and video lists. It replaces the side rail and
 * the default top bar while the LTX style is on, reusing the same app handlers.
 */
export default function LtxTopBar({
  mode = 'jav',
  onHome,
  onSelectTab,
  onOpenTags,
  onOpenDownload,
  onOpenDisplaySettings,
  onOpenGlobalSettings,
  searchInput,
  searchHref,
  searchReadOnly = false,
  onSearchInputChange,
  onSubmitSearch,
  onRandomClick,
  randomActive = false,
  favorites,
}) {
  const headerRef = useRef(null)
  const searchRef = useRef(null)
  const [navAnchor, setNavAnchor] = useState(null)
  const [stockAnchor, setStockAnchor] = useState(null)
  const [favoritesOpen, setFavoritesOpen] = useState(false)
  const favoritesRef = useRef(null)
  const { setUiStyle } = useAppTheme()
  const isVideo = mode === 'video'
  // A video quick sort is active only as a temporary sort, so clicking it again restores the default.
  const { sort, effectiveSort, temporarySort, setTempSort, ltxLocal } = useStore(
    useShallow((state) => {
      const jav = resolveJavSort(state)
      return {
        sort: isVideo ? state.videoTempSort : jav.sort,
        effectiveSort: isVideo ? state.videoTempSort || state.sortOrder : jav.sort,
        temporarySort: isVideo ? Boolean(state.videoTempSort) : jav.source === 'temporary',
        setTempSort: isVideo ? state.setVideoTempSort : state.setJavTempSort,
        ltxLocal: normalizeLtxLocal(state.ltxLocal),
      }
    })
  )
  const [railCollapsed, toggleRail] = useIdolSidebarPreference()
  const hasRail = !isVideo
  const searchLabel = isVideo
    ? zh('搜索文件名', 'Search filename')
    : zh('搜索番号 / 标题 / 女优', 'Search code / title / idol')

  // The hidden default top bar keeps measuring itself; ltx.css maps --topbar-height
  // to this value so sticky content follows the LTX header instead.
  useEffect(() => {
    const root = document.documentElement
    root.dataset.ltxShell = 'true'
    const update = () => {
      const height = headerRef.current?.getBoundingClientRect().height || 0
      root.style.setProperty('--ltx-topbar-height', `${height}px`)
    }
    update()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    if (headerRef.current) observer?.observe(headerRef.current)
    return () => {
      observer?.disconnect()
      delete root.dataset.ltxShell
      root.style.removeProperty('--ltx-topbar-height')
    }
  }, [])

  // "/" focuses search, as on the LTX site.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
      if (isEditableTarget(event.target) || document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!favoritesOpen) return undefined
    const close = (event) => {
      if (!favoritesRef.current?.contains(event.target)) setFavoritesOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [favoritesOpen])

  const stockLabel = STOCK_OPTIONS.find(([value]) => value === ltxLocal)?.[1]
  const selectedFavorite = (favorites?.groups || []).find(
    (group) => Number(group?.id) === Number(favorites?.selectedGroupId)
  )

  return (
    <header
      ref={headerRef}
      className="ltx-topbar"
      data-rail={hasRail && !railCollapsed}
      aria-label={zh('顶部导航', 'Top navigation')}
    >
      <div className="ltx-topbar__start">
        <button
          type="button"
          className="ltx-icon-button"
          aria-label={zh('切换页面', 'Switch section')}
          aria-haspopup="menu"
          aria-expanded={Boolean(navAnchor)}
          onClick={(event) => setNavAnchor(event.currentTarget)}
        >
          <MenuRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          className="ltx-brand"
          onClick={onHome}
          aria-label={zh('返回当前页面首页', 'Return to current section home')}
        >
          <span className="ltx-brand__chip">JavBoss</span>
          <span className="ltx-brand__text">{zh('资源库', 'Library')}</span>
        </button>
        {hasRail ? (
          <button
            type="button"
            className="ltx-icon-button ltx-rail-toggle"
            aria-label={
              railCollapsed
                ? zh('展开女优侧边栏', 'Expand idol sidebar')
                : zh('收起女优侧边栏', 'Collapse idol sidebar')
            }
            aria-pressed={!railCollapsed}
            title={
              railCollapsed
                ? zh('展开女优侧边栏', 'Expand idol sidebar')
                : zh('收起女优侧边栏', 'Collapse idol sidebar')
            }
            onClick={toggleRail}
          >
            <ViewSidebarOutlinedIcon fontSize="small" sx={{ transform: 'scaleX(-1)' }} />
          </button>
        ) : null}
      </div>
      <Menu
        open={Boolean(navAnchor)}
        anchorEl={navAnchor}
        onClose={() => setNavAnchor(null)}
        disableScrollLock
        slotProps={{ list: { 'aria-label': zh('切换页面', 'Switch section') } }}
      >
        {SECTIONS.map(([tab, label]) => (
          <MenuItem
            key={tab}
            selected={tab === (isVideo ? 'video' : 'list')}
            onClick={() => {
              setNavAnchor(null)
              onSelectTab?.(tab)
            }}
          >
            {label}
          </MenuItem>
        ))}
        <MenuItem
          onClick={() => {
            setNavAnchor(null)
            onOpenTags?.()
          }}
        >
          {zh('标签', 'Tags')}
        </MenuItem>
      </Menu>

      <form className="ltx-search" onSubmit={onSubmitSearch} role="search">
        <SearchIcon className="ltx-search__icon" fontSize="small" />
        <input
          ref={searchRef}
          value={searchInput}
          readOnly={searchReadOnly}
          onChange={(event) =>
            onSearchInputChange?.(event.target.value, { composing: event.nativeEvent.isComposing })
          }
          onCompositionEnd={(event) => onSearchInputChange?.(event.currentTarget.value)}
          placeholder={searchLabel}
          aria-label={searchLabel}
        />
        <a
          className="sr-only"
          href={searchHref}
          onClick={(event) => {
            event.preventDefault()
            onSubmitSearch?.(event)
          }}
        >
          {zh('应用搜索', 'Apply search')}
        </a>
        <kbd className="ltx-search__kbd" aria-hidden="true">
          /
        </kbd>
      </form>

      <div className="ltx-topbar__pills">
        <div className="ltx-sort-pill" role="group" aria-label={zh('快捷排序', 'Quick sort')}>
          {QUICK_SORTS[mode].map(({ value, label, icon: Icon }) => {
            const active = !randomActive && sort === value
            return (
              <button
                key={value}
                type="button"
                className="ltx-opt"
                aria-pressed={active}
                onClick={() => setTempSort?.(active ? '' : value)}
              >
                <Icon sx={{ fontSize: 14 }} />
                {label}
              </button>
            )
          })}
          {onRandomClick ? (
            <button
              type="button"
              className="ltx-opt"
              aria-pressed={randomActive}
              onClick={onRandomClick}
            >
              <ShuffleOutlinedIcon sx={{ fontSize: 14 }} />
              {zh('随机', 'Random')}
            </button>
          ) : null}
          <SortMenu
            {...SORT_MENUS[mode]}
            value={effectiveSort}
            onSelect={setTempSort}
            onRestore={temporarySort ? () => setTempSort?.('') : null}
          />
        </div>
        <button
          type="button"
          className={`ltx-pill ltx-pill--accent ${ltxLocal ? 'ltx-pill--active' : ''}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(stockAnchor)}
          aria-label={zh('入库筛选', 'Stock filter')}
          onClick={(event) => setStockAnchor(event.currentTarget)}
        >
          <Inventory2OutlinedIcon sx={{ fontSize: 15 }} />
          {ltxLocal ? stockLabel : zh('入库', 'Stock')}
          <ExpandMoreRoundedIcon sx={{ fontSize: 16 }} />
        </button>
        <Menu
          open={Boolean(stockAnchor)}
          anchorEl={stockAnchor}
          onClose={() => setStockAnchor(null)}
          disableScrollLock
        >
          {STOCK_OPTIONS.map(([value, label]) => (
            <MenuItem
              key={value || 'all'}
              selected={ltxLocal === value}
              onClick={() => {
                setStockAnchor(null)
                useStore.getState().setLtxFilters({ ltxLocal: value })
              }}
            >
              {label}
            </MenuItem>
          ))}
        </Menu>
      </div>

      <div className="ltx-topbar__end">
        {favorites ? (
          <div ref={favoritesRef} className="relative">
            <button
              type="button"
              className={`ltx-pill ${selectedFavorite ? 'ltx-pill--active' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={favoritesOpen}
              onClick={() => {
                if (!favoritesOpen) favorites?.onOpen?.()
                setFavoritesOpen((open) => !open)
              }}
            >
              <FavoriteBorderRoundedIcon sx={{ fontSize: 15 }} />
              <span className="max-w-28 truncate">
                {selectedFavorite?.name || zh('收藏', 'Favorites')}
              </span>
            </button>
            {favoritesOpen ? (
              <div className="ltx-favorites-menu">
                <FavoriteGroupMenu
                  title={zh('作品收藏夹', 'Work favorites')}
                  groups={favorites?.groups}
                  selectedGroupId={favorites?.selectedGroupId}
                  loading={favorites?.loading}
                  error={favorites?.error}
                  buildGroupUrl={favorites?.buildGroupUrl}
                  onSelect={(groupId) => {
                    favorites?.onSelect?.(groupId)
                    setFavoritesOpen(false)
                  }}
                  onOpenManager={(group) => favorites?.onOpenManager?.(group)}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        <button
          type="button"
          className="ltx-icon-button"
          onClick={onOpenDownload}
          aria-label={zh('下载', 'Downloads')}
          title={zh('下载', 'Downloads')}
        >
          <DownloadOutlinedIcon fontSize="small" />
        </button>
        <button
          type="button"
          className="ltx-icon-button"
          onClick={onOpenDisplaySettings}
          aria-label={zh('显示', 'Display')}
          title={zh('显示', 'Display')}
        >
          <DisplaySettingsOutlinedIcon fontSize="small" />
        </button>
        <button
          type="button"
          className="ltx-icon-button"
          onClick={onOpenGlobalSettings}
          aria-label={zh('设置', 'Settings')}
          title={zh('设置', 'Settings')}
        >
          <SettingsOutlinedIcon fontSize="small" />
        </button>
        <button
          type="button"
          className="ltx-icon-button ltx-icon-button--accent"
          onClick={() => setUiStyle?.('default')}
          aria-label={zh('退出 LTX 风格', 'Leave LTX style')}
          title={zh('退出 LTX 风格', 'Leave LTX style')}
        >
          <AutoAwesomeOutlinedIcon fontSize="small" />
        </button>
      </div>
    </header>
  )
}
