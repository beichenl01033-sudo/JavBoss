import { useStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import { useState, useEffect } from 'react'
import { directoryScopeKey } from '@/query/listQueries'
import useWatchedTimeSync from '@/query/useWatchedTimeSync'
import useHighlightSync from '@/features/highlights/hooks/useHighlightSync'
import { isDirectoryScanning } from '@/features/directories/scanStatus'

export default function useApplicationData(settingsOpen) {
  useWatchedTimeSync()
  useHighlightSync()
  const { loadConfig, loadDirectories, loadTags, loadJavTags, videoHideJav } = useStore(
    useShallow((state) => ({
      loadConfig: state.loadConfig,
      loadDirectories: state.loadDirectories,
      loadTags: state.loadTags,
      loadJavTags: state.loadJavTags,
      videoHideJav: state.videoHideJav,
    }))
  )
  const [configLoaded, setConfigLoaded] = useState(false)

  // Only scope changes and transitions between idle and scanning affect the app shell.
  // The selected directory and subdirectory scope tag counts as well.
  const scopeKey = useStore(directoryScopeKey)
  const selectedDirectoryId = useStore((state) => state.selectedDirectoryId)
  const videoSubdirectory = useStore((state) => state.videoSubdirectory)
  const directoryStateKey = `${scopeKey}|selected:${selectedDirectoryId || 0}|subdirectory:${videoSubdirectory || ''}`
  const scanning = useStore((state) => state.directories.some(isDirectoryScanning))

  useEffect(() => {
    let mounted = true
    loadConfig().finally(() => {
      if (mounted) setConfigLoaded(true)
    })
    return () => {
      mounted = false
    }
  }, [loadConfig])

  useEffect(() => {
    if (!settingsOpen) loadDirectories()
  }, [loadDirectories, settingsOpen])

  const refreshInterval = scanning ? 1000 : 15000
  useEffect(() => {
    // DirectoryManager handles refreshes while settings are open and pauses
    // them during scrape details. Idle polling also picks up scans started by other clients.
    if (settingsOpen) return undefined
    let cancelled = false
    const refresh = async () => {
      await loadDirectories()
      if (!cancelled) timer = window.setTimeout(refresh, refreshInterval)
    }
    let timer = window.setTimeout(refresh, refreshInterval)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [loadDirectories, refreshInterval, settingsOpen])

  useEffect(() => {
    loadTags({ skipUnchanged: true })
    loadJavTags({ skipUnchanged: true })
  }, [loadTags, loadJavTags, directoryStateKey, videoHideJav])
  return { configLoaded, directoryStateKey }
}
