import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createTheme, ThemeProvider } from '@mui/material'
import {
  applyTheme,
  normalizeTheme,
  readTheme,
  resolveTheme,
  SYSTEM_THEME_QUERY,
  THEME_STORAGE_KEY,
} from '@/app/theme/preferences'
import {
  applyUiStyle,
  normalizeUiStyle,
  readUiStyle,
  UI_STYLE_STORAGE_KEY,
  writeUiStyle,
} from '@/app/theme/uiStyle'
import '@/app/theme/ltx.css'

const ThemeContext = createContext({
  preference: 'light',
  setPreference: null,
  uiStyle: 'default',
  setUiStyle: null,
})

export function useAppTheme() {
  return useContext(ThemeContext)
}

export default function AppThemeProvider({ children }) {
  const [preference, updatePreference] = useState(readTheme)
  const [systemDark, setSystemDark] = useState(() => matchMedia(SYSTEM_THEME_QUERY).matches)
  const [uiStyle, updateUiStyle] = useState(readUiStyle)
  const ltx = uiStyle === 'ltx'
  // The LTX style is a dark design; it overrides the light/dark preference while on.
  const mode = ltx ? 'dark' : resolveTheme(preference, systemDark)

  useLayoutEffect(() => {
    applyTheme(mode)
    applyUiStyle(uiStyle)
  }, [mode, uiStyle])

  useEffect(() => {
    const media = matchMedia(SYSTEM_THEME_QUERY)
    const onSystemChange = () => setSystemDark(media.matches)
    const onStorage = (event) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) updatePreference(readTheme())
      if (event.key === UI_STYLE_STORAGE_KEY || event.key === null) updateUiStyle(readUiStyle())
    }
    media.addEventListener('change', onSystemChange)
    window.addEventListener('storage', onStorage)
    onSystemChange()
    return () => {
      media.removeEventListener('change', onSystemChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          mode,
          ...(mode === 'dark'
            ? ltx
              ? {
                  background: { default: '#0b0b0d', paper: '#16161a' },
                  text: { primary: '#ededf0', secondary: '#a1a1aa' },
                  divider: '#26262d',
                  primary: { main: '#3762d6', dark: '#2d52b5' },
                  action: { hover: '#1f1f25' },
                }
              : {
                  background: { default: '#181818', paper: '#262626' },
                  text: { primary: '#f2f2f2', secondary: '#a3a3a3' },
                  divider: '#383838',
                  primary: { main: '#3b82f6', dark: '#2563eb' },
                  action: { hover: '#303030' },
                }
            : {}),
        },
        components: {
          ...(mode === 'dark'
            ? {
                MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
                MuiAlert: {
                  styleOverrides: {
                    standardInfo: {
                      backgroundColor: 'var(--theme-blue-surface)',
                      color: 'var(--theme-blue-text)',
                      '& .MuiAlert-icon': { color: 'inherit', opacity: 1 },
                    },
                  },
                },
                MuiButton: {
                  styleOverrides: {
                    root: ({ ownerState }) =>
                      ownerState.color === 'primary' && ownerState.variant !== 'contained'
                        ? {
                            color: 'var(--theme-blue-text)',
                            ...(ownerState.variant === 'outlined'
                              ? { borderColor: 'var(--theme-blue-border)' }
                              : {}),
                            '&:hover': { backgroundColor: 'var(--theme-blue-surface)' },
                          }
                        : {},
                  },
                },
                MuiMenuItem: {
                  styleOverrides: {
                    root: {
                      '&.Mui-selected': {
                        backgroundColor: 'var(--theme-blue-surface)',
                        color: 'var(--theme-blue-text)',
                        '&:hover, &.Mui-focusVisible': {
                          backgroundColor: 'var(--theme-blue-hover)',
                        },
                      },
                    },
                  },
                },
              }
            : {}),
        },
      }),
    [mode, ltx]
  )
  const value = useMemo(
    () => ({
      preference,
      setPreference: (value) => {
        const next = normalizeTheme(value)
        updatePreference(next)
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next)
          return true
        } catch {
          return false
        }
      },
      uiStyle,
      setUiStyle: (value) => {
        const next = normalizeUiStyle(value)
        updateUiStyle(next)
        return writeUiStyle(next)
      },
    }),
    [preference, uiStyle]
  )

  return (
    <ThemeContext.Provider value={value}>
      <ThemeProvider theme={theme}>{children}</ThemeProvider>
    </ThemeContext.Provider>
  )
}
