export const UI_STYLE_STORAGE_KEY = 'javboss.ui-style'
export const UI_STYLES = ['default', 'ltx']

export function normalizeUiStyle(value) {
  return UI_STYLES.includes(value) ? value : 'default'
}

export function readUiStyle() {
  try {
    return normalizeUiStyle(localStorage.getItem(UI_STYLE_STORAGE_KEY))
  } catch {
    return 'default'
  }
}

export function writeUiStyle(value) {
  try {
    localStorage.setItem(UI_STYLE_STORAGE_KEY, normalizeUiStyle(value))
    return true
  } catch {
    return false
  }
}

// ltx.css scopes every rule to this attribute, so the default style is untouched.
export function applyUiStyle(style) {
  if (style !== 'ltx') {
    delete document.documentElement.dataset.uiStyle
    return
  }
  document.documentElement.dataset.uiStyle = 'ltx'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0b0b0d')
}
