import { useEffect, useId, useState } from 'react'
import { Switch } from '@mui/material'
import { fetchAutoScanSettings, updateAutoScanSettings } from '@/features/directories/api'
import { getErrorMessage } from '@/utils/errors'
import { zh } from '@/utils/i18n'

const INTERVAL_OPTIONS = [15, 30, 60, 120, 360, 720, 1440]

function intervalLabel(minutes) {
  if (minutes < 60) return zh(`每 ${minutes} 分钟`, `Every ${minutes} minutes`)
  const hours = minutes / 60
  return hours === 1 ? zh('每小时', 'Every hour') : zh(`每 ${hours} 小时`, `Every ${hours} hours`)
}

export default function DirectoryAutoScanSettings() {
  const id = useId()
  const [settings, setSettings] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    fetchAutoScanSettings(controller.signal)
      .then(setSettings)
      .catch((err) => {
        if (!controller.signal.aborted) setError(getErrorMessage(err))
      })
    return () => controller.abort()
  }, [])

  const save = async (changes) => {
    const previous = settings
    const next = { ...settings, ...changes }
    setSettings(next)
    setSaving(true)
    setError('')
    try {
      setSettings(await updateAutoScanSettings(next))
    } catch (err) {
      setSettings(previous)
      setError(getErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const intervals = settings
    ? [...new Set([...INTERVAL_OPTIONS, settings.interval_minutes])].sort((a, b) => a - b)
    : INTERVAL_OPTIONS

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-lg border border-gray-200 px-3 py-2.5 text-sm dark:border-ui-border"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 id={`${id}-title`} className="font-medium text-zinc-900 dark:text-ui-text">
          {zh('自动同步', 'Automatic sync')}
        </h3>
        <label className="inline-flex items-center gap-1">
          <Switch
            size="small"
            checked={Boolean(settings?.enabled)}
            disabled={!settings || saving}
            onChange={(event) => save({ enabled: event.target.checked })}
          />
          {zh('定时扫描所有目录', 'Scan all directories on a schedule')}
        </label>
        <select
          aria-label={zh('自动同步间隔', 'Automatic sync interval')}
          value={settings?.interval_minutes ?? ''}
          disabled={!settings?.enabled || saving}
          onChange={(event) => save({ interval_minutes: Number(event.target.value) })}
          className="rounded border border-gray-300 bg-white px-2 py-1 disabled:opacity-60 dark:border-ui-border dark:bg-ui-surface"
        >
          {intervals.map((minutes) => (
            <option key={minutes} value={minutes}>
              {intervalLabel(minutes)}
            </option>
          ))}
        </select>
      </div>
      <p className="mt-1.5 text-xs leading-5 text-zinc-500 dark:text-ui-faint">
        {zh(
          '只同步新增、改动和删除的文件，已补全资料的影片不会重新刮削。停止的扫描或暂时无法访问的目录会在下一个周期再试。',
          'Only new, changed and removed files are synchronized; videos with complete metadata are not scraped again. Stopped scans and unavailable directories are retried in the next period.'
        )}
      </p>
      {error ? (
        <p role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-300">
          {error}
        </p>
      ) : null}
    </section>
  )
}
