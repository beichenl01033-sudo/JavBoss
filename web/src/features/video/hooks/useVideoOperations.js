import { useStore, videoSelectionKey } from '@/store'
import { useState, useCallback } from 'react'
import { zh } from '@/utils/i18n'
import { getErrorMessage } from '@/utils/errors'
import { suggestLtxFilename } from '@/features/ltx/model'
import { fetchVideoJavScrapePossibleCodes } from '@/features/jav/api'

export default function useVideoOperations({ showCenterToast, showToast }) {
  const [scrapeSettingsVideo, setScrapeSettingsVideo] = useState(null)

  const [scrapeSettingsSaving, setScrapeSettingsSaving] = useState(false)

  const handleRenameVideo = useCallback(
    async (video, options = {}) => {
      const locationId = Number(video?.location_id)
      if (!video?.id || !Number.isFinite(locationId) || locationId <= 0) {
        showCenterToast(zh('无法重命名：缺少文件位置', 'Cannot rename: missing file location'))
        return
      }
      const currentName =
        String(video?.filename || '')
          .trim()
          .split(/[\\/]/)
          .pop() ||
        String(video?.path || '')
          .split(/[\\/]/)
          .pop()
      const isLtxAction = typeof options.ltx === 'boolean'
      let defaultName = currentName
      if (isLtxAction) {
        let code = String(video?.jav?.code || video?.locations?.[0]?.jav?.code || '').trim()
        if (options.ltx && !code) {
          showCenterToast(
            zh(
              '请先在刮削设置中关联影片番号，再标记为 LTX',
              'Link a movie code in scrape settings before marking LTX'
            )
          )
          setScrapeSettingsVideo(video)
          return
        }
        try {
          defaultName = suggestLtxFilename(currentName, code, options.ltx)
        } catch (err) {
          showCenterToast(getErrorMessage(err))
          return
        }
      }
      const nextName = window.prompt(
        isLtxAction
          ? zh(
              `${options.ltx ? '标记为 LTX' : '取消 LTX 标记'}：将实际重命名文件及同名字幕/NFO/封面。\n原文件：${currentName}\n请确认新文件名（同名文件不会覆盖）：`,
              `Rename video and matching sidecars.\nOriginal: ${currentName}\nConfirm the new filename (no overwrites):`
            )
          : zh('重命名视频文件', 'Rename video file'),
        defaultName
      )
      if (nextName == null) return
      const filename = nextName.trim()
      if (!filename || filename === currentName) return
      try {
        const updated = await useStore.getState().renameVideo(video, filename, options)
        const targetKey = videoSelectionKey(video)
        // LTX badges read renamed filenames before the next list refresh.
        useStore.setState((state) => ({
          videoLocationUpdates: {
            ...state.videoLocationUpdates,
            [targetKey]: {
              path: updated.path,
              filename: updated.filename,
              modified_at: updated.modified_at,
            },
          },
        }))
        await useStore.getState().refreshLtxResults()
        window.dispatchEvent(new Event('javboss-ltx-changed'))
      } catch (err) {
        console.error(zh('重命名视频失败', 'Failed to rename video'), err)
        showCenterToast(getErrorMessage(err))
      }
    },
    [showCenterToast]
  )

  const handleDeleteVideo = useCallback(
    async (video) => {
      const locationId = Number(video?.location_id)
      if (!video?.id || !Number.isFinite(locationId) || locationId <= 0) {
        showCenterToast(zh('无法删除：缺少文件位置', 'Cannot delete: missing file location'))
        return
      }
      const label = String(video?.filename || video?.path || `#${video.id}`)
      if (!window.confirm(zh(`确定删除视频文件“${label}”吗？`, `Delete video file "${label}"?`))) {
        return
      }
      try {
        await useStore.getState().deleteVideo(video)
      } catch (err) {
        console.error(zh('删除视频失败', 'Failed to delete video'), err)
        showCenterToast(getErrorMessage(err))
      }
    },
    [showCenterToast]
  )

  const handleOpenScrapeSettings = useCallback((video) => {
    setScrapeSettingsVideo(video)
  }, [])

  const handleSaveScrapeSettings = useCallback(
    async ({ mode, code }) => {
      const video = scrapeSettingsVideo
      if (!video?.id) return
      setScrapeSettingsSaving(true)
      try {
        setScrapeSettingsVideo(
          await useStore.getState().saveVideoScrapeSettings(video, { mode, code })
        )
        showToast(
          mode === 'auto' || mode === 'code'
            ? zh(
                '刮削设置已保存，点击重新刮削或下次扫描目录时生效',
                'Scrape settings saved. They’ll take effect when you click “Scrape again” or the next time the directory is scanned.'
              )
            : zh('刮削设置已保存', 'Scrape settings saved')
        )
      } finally {
        setScrapeSettingsSaving(false)
      }
    },
    [scrapeSettingsVideo, showToast]
  )

  const handleFetchScrapePossibleCodes = useCallback(
    async (locationId) => {
      const video = scrapeSettingsVideo
      if (!video?.id) throw new Error(zh('缺少视频 ID', 'Missing video ID'))
      return fetchVideoJavScrapePossibleCodes(video.id, locationId)
    },
    [scrapeSettingsVideo]
  )

  const handleManualScrape = useCallback(
    async (info) => {
      const video = scrapeSettingsVideo
      if (!video?.id) return
      const locationId = Number(video.location_id)
      if (!Number.isFinite(locationId) || locationId <= 0) {
        throw new Error(zh('缺少视频位置 ID', 'Missing video location ID'))
      }
      setScrapeSettingsSaving(true)
      try {
        setScrapeSettingsVideo(await useStore.getState().saveManualScrape(video, locationId, info))
        showToast(zh('手动刮削已保存', 'Manual scrape saved'))
      } finally {
        setScrapeSettingsSaving(false)
      }
    },
    [scrapeSettingsVideo, showToast]
  )

  return {
    scrapeSettingsVideo,
    setScrapeSettingsVideo,
    scrapeSettingsSaving,
    handleRenameVideo,
    handleDeleteVideo,
    handleOpenScrapeSettings,
    handleSaveScrapeSettings,
    handleFetchScrapePossibleCodes,
    handleManualScrape,
  }
}
