import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined'
import { useAppTheme } from '@/app/theme/AppThemeProvider'
import { zh } from '@/utils/i18n'

export default function UiStyleToggle() {
  const { uiStyle, setUiStyle } = useAppTheme()
  const active = uiStyle === 'ltx'
  const label = zh('LTX 风格', 'LTX style')
  // The rail is narrow; the full name stays in the accessible label and tooltip.
  const shortLabel = 'LTX'
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      title={
        active
          ? zh(
              '已开启 LTX 风格，点击恢复默认样式',
              'LTX style is on; click to restore the default style'
            )
          : zh('切换到 LTX 风格', 'Switch to LTX style')
      }
      onClick={() => setUiStyle?.(active ? 'default' : 'ltx')}
      className={`side-tabs__button ui-style-toggle w-full ${active ? 'ui-style-toggle--active' : ''}`}
    >
      <AutoAwesomeOutlinedIcon className="side-tabs__icon" fontSize="small" />
      <span className="side-tabs__label">{shortLabel}</span>
    </button>
  )
}
