import { zh } from '@/utils/i18n'

export const PLAYER_HOTKEY_ACTIONS = {
  SEEK: 'seek',
  VOLUME: 'volume',
  SCREENSHOT: 'screenshot',
  PLAYLIST_PREV: 'playlist_prev',
  PLAYLIST_NEXT: 'playlist_next',
  FULLSCREEN: 'fullscreen',
  MUTE: 'mute',
  TOGGLE_PLAYLIST: 'toggle_playlist',
  LOCATE_CURRENT: 'locate_current',
  ADD_HIGHLIGHT: 'add_highlight',
  TOGGLE_HIGHLIGHTS: 'toggle_highlights',
  ROTATE: 'rotate',
}

const VALID_PLAYER_HOTKEY_ACTIONS = new Set(Object.values(PLAYER_HOTKEY_ACTIONS))

export const PLAYER_HOTKEY_WHEEL_UP = 'WheelUp'
export const PLAYER_HOTKEY_WHEEL_DOWN = 'WheelDown'

export function playerHotkeyActionNeedsAmount(action) {
  return action === PLAYER_HOTKEY_ACTIONS.SEEK || action === PLAYER_HOTKEY_ACTIONS.VOLUME
}

export function getPlayerHotkeyActionOptions() {
  return [
    { value: PLAYER_HOTKEY_ACTIONS.SEEK, label: zh('调节进度', 'Seek') },
    { value: PLAYER_HOTKEY_ACTIONS.VOLUME, label: zh('调节音量', 'Volume') },
    { value: PLAYER_HOTKEY_ACTIONS.SCREENSHOT, label: zh('截图', 'Screenshot') },
    { value: PLAYER_HOTKEY_ACTIONS.PLAYLIST_PREV, label: zh('上一个视频', 'Previous video') },
    { value: PLAYER_HOTKEY_ACTIONS.PLAYLIST_NEXT, label: zh('下一个视频', 'Next video') },
    { value: PLAYER_HOTKEY_ACTIONS.FULLSCREEN, label: zh('全屏/退出全屏', 'Toggle fullscreen') },
    { value: PLAYER_HOTKEY_ACTIONS.MUTE, label: zh('静音/取消静音', 'Toggle mute') },
    {
      value: PLAYER_HOTKEY_ACTIONS.TOGGLE_PLAYLIST,
      label: zh('显示/隐藏播放列表', 'Show/hide playlist'),
    },
    {
      value: PLAYER_HOTKEY_ACTIONS.LOCATE_CURRENT,
      label: zh('播放列表回到当前视频', 'Reveal current video in playlist'),
    },
    // Highlights exist only in the MPV player; the web player ignores these.
    {
      value: PLAYER_HOTKEY_ACTIONS.ADD_HIGHLIGHT,
      label: zh('添加亮点（仅 MPV）', 'Add highlight (MPV only)'),
    },
    {
      value: PLAYER_HOTKEY_ACTIONS.TOGGLE_HIGHLIGHTS,
      label: zh('显示/隐藏亮点列表（仅 MPV）', 'Show/hide highlights (MPV only)'),
    },
    { value: PLAYER_HOTKEY_ACTIONS.ROTATE, label: zh('旋转画面', 'Rotate picture') },
  ]
}

export const DEFAULT_PLAYER_HOTKEYS = [
  { key: 'a', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: -1 },
  { key: 'z', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: 1 },
  { key: 's', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: -5 },
  { key: 'x', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: 5 },
  { key: 'd', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: -30 },
  { key: 'c', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: 30 },
  { key: 'f', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: -300 },
  { key: 'v', action: PLAYER_HOTKEY_ACTIONS.SEEK, amount: 300 },
  { key: 'q', action: PLAYER_HOTKEY_ACTIONS.VOLUME, amount: -5 },
  { key: 'w', action: PLAYER_HOTKEY_ACTIONS.VOLUME, amount: 5 },
  { key: 'e', action: PLAYER_HOTKEY_ACTIONS.SCREENSHOT, amount: 0 },
  { key: 'PageUp', action: PLAYER_HOTKEY_ACTIONS.PLAYLIST_PREV, amount: 0 },
  { key: 'PageDown', action: PLAYER_HOTKEY_ACTIONS.PLAYLIST_NEXT, amount: 0 },
  { key: 'Enter', action: PLAYER_HOTKEY_ACTIONS.FULLSCREEN, amount: 0 },
  { key: 'm', action: PLAYER_HOTKEY_ACTIONS.MUTE, amount: 0 },
  { key: 'l', action: PLAYER_HOTKEY_ACTIONS.TOGGLE_PLAYLIST, amount: 0 },
  { key: 'h', action: PLAYER_HOTKEY_ACTIONS.ADD_HIGHLIGHT, amount: 0 },
  { key: 'j', action: PLAYER_HOTKEY_ACTIONS.TOGGLE_HIGHLIGHTS, amount: 0 },
  { key: 'r', action: PLAYER_HOTKEY_ACTIONS.ROTATE, amount: 0 },
  { key: PLAYER_HOTKEY_WHEEL_UP, action: PLAYER_HOTKEY_ACTIONS.VOLUME, amount: 5 },
  { key: PLAYER_HOTKEY_WHEEL_DOWN, action: PLAYER_HOTKEY_ACTIONS.VOLUME, amount: -5 },
]
function cloneDefaultPlayerHotkeys() {
  return DEFAULT_PLAYER_HOTKEYS.map((item) => ({ ...item }))
}

const INVALID_SINGLE_KEYS = new Set([''])
const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
  'Symbol',
  'Tab',
])

export function normalizePlayerHotkeyKey(raw) {
  if (raw == null) return ''
  const text = String(raw)
  if (text === ' ') return ' '
  const trimmed = text.trim()
  if (!trimmed) return ''
  if (trimmed === 'Spacebar') return ' '
  if (trimmed === 'Esc') return 'Escape'
  if (trimmed.length === 1) return trimmed.toLowerCase()
  return trimmed
}

export function formatPlayerHotkeyKey(key) {
  const normalized = normalizePlayerHotkeyKey(key)
  if (!normalized) return ''
  if (normalized === ' ') return 'Space'
  if (normalized === PLAYER_HOTKEY_WHEEL_UP) return zh('滚轮上', 'Wheel up')
  if (normalized === PLAYER_HOTKEY_WHEEL_DOWN) return zh('滚轮下', 'Wheel down')
  return normalized.length === 1 ? normalized.toUpperCase() : normalized
}

export function describePlayerHotkey(item) {
  const key = formatPlayerHotkeyKey(item.key)
  const amount = item.amount > 0 ? `+${item.amount}` : String(item.amount)
  if (item.action === PLAYER_HOTKEY_ACTIONS.SEEK) {
    return zh(`${key}：进度 ${amount} 秒`, `${key}: Seek ${amount} seconds`)
  }
  if (item.action === PLAYER_HOTKEY_ACTIONS.VOLUME) {
    return zh(`${key}：音量 ${amount}%`, `${key}: Volume ${amount}%`)
  }
  const option = getPlayerHotkeyActionOptions().find((entry) => entry.value === item.action)
  return zh(`${key}：${option?.label || ''}`, `${key}: ${option?.label || ''}`)
}
export function isReservedPlayerHotkeyKey(key) {
  const normalized = normalizePlayerHotkeyKey(key)
  return normalized === ' ' || normalized === 'Escape'
}

export function isSupportedPlayerHotkeyKey(key) {
  const normalized = normalizePlayerHotkeyKey(key)
  if (INVALID_SINGLE_KEYS.has(normalized) || MODIFIER_KEYS.has(normalized)) {
    return false
  }
  return normalized !== 'Unidentified' && normalized !== 'Process'
}

export function normalizePlayerHotkey(entry) {
  if (!entry || typeof entry !== 'object') return null
  const key = normalizePlayerHotkeyKey(entry.key)
  const action = VALID_PLAYER_HOTKEY_ACTIONS.has(entry.action) ? entry.action : ''
  const needsAmount = playerHotkeyActionNeedsAmount(action)
  const amount = needsAmount ? Number(entry.amount) : 0
  if (!key || !action || !Number.isFinite(amount)) {
    return null
  }
  if (needsAmount && amount === 0) {
    return null
  }
  if (!isSupportedPlayerHotkeyKey(key) || isReservedPlayerHotkeyKey(key)) {
    return null
  }
  if (action === PLAYER_HOTKEY_ACTIONS.VOLUME && Math.abs(amount) > 100) {
    return null
  }
  return { key, action, amount }
}
export function normalizePlayerHotkeysList(entries) {
  if (!Array.isArray(entries)) return []
  if (entries.length === 0) return cloneDefaultPlayerHotkeys()
  const normalized = []
  const seen = new Set()
  for (const entry of entries) {
    const item = normalizePlayerHotkey(entry)
    if (!item || seen.has(item.key)) continue
    seen.add(item.key)
    normalized.push(item)
  }
  if (
    !normalized.some((item) => item.action === PLAYER_HOTKEY_ACTIONS.SCREENSHOT) &&
    !seen.has('e')
  ) {
    normalized.push({ key: 'e', action: PLAYER_HOTKEY_ACTIONS.SCREENSHOT, amount: 0 })
  }
  return normalized
}

export function parsePlayerHotkeys(rawValue) {
  if (Array.isArray(rawValue)) {
    return normalizePlayerHotkeysList(rawValue)
  }
  if (rawValue == null || String(rawValue).trim() === '') {
    return cloneDefaultPlayerHotkeys()
  }
  try {
    const parsed = JSON.parse(String(rawValue))
    if (!Array.isArray(parsed)) {
      return cloneDefaultPlayerHotkeys()
    }
    return normalizePlayerHotkeysList(parsed)
  } catch {
    return cloneDefaultPlayerHotkeys()
  }
}
