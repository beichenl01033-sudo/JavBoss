import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'javboss.jav.idolSidebarCollapsed'
const listeners = new Set()

function readCollapsed() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

let collapsedState = readCollapsed()

function notify() {
  for (const listener of listeners) listener()
}

// Native storage events synchronize other tabs without affecting query state.
function onStorage(event) {
  let storage
  try {
    storage = window.localStorage
  } catch {
    return
  }
  if (event.storageArea !== storage || (event.key !== STORAGE_KEY && event.key !== null)) return
  collapsedState = event.newValue === 'true'
  notify()
}

function subscribe(listener) {
  if (!listeners.size) window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}

const getSnapshot = () => collapsedState

/**
 * The idol sidebar's collapsed state. Shared by every caller in the page, so a toggle
 * outside the sidebar (the LTX header) and the sidebar itself stay in step.
 */
export default function useIdolSidebarPreference() {
  const collapsed = useSyncExternalStore(subscribe, getSnapshot)

  const toggleCollapsed = () => {
    collapsedState = !collapsedState
    try {
      localStorage.setItem(STORAGE_KEY, String(collapsedState))
    } catch {
      // Keep the control usable when browser storage is blocked or full.
    }
    notify()
  }

  return [collapsed, toggleCollapsed]
}
