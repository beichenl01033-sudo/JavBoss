import { useCallback, useEffect, useRef } from 'react'

export const LIVE_SEARCH_DELAY_MS = 400
// Live commits closer together than this refine one history entry, so Back
// returns to the state before the search instead of stepping through letters.
const LIVE_SEARCH_SESSION_MS = 3000

/**
 * Commits a search draft after typing pauses. commit(term, options) applies the
 * query; getCommitted and getDraft read the latest committed term and input.
 */
export default function useLiveSearch({ commit, getCommitted, getDraft }) {
  const latest = useRef({ commit, getCommitted, getDraft })
  latest.current = { commit, getCommitted, getDraft }
  const timerRef = useRef(null)
  const sessionRef = useRef({ term: null, at: 0 })

  const cancel = useCallback(() => {
    window.clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  useEffect(() => cancel, [cancel])

  const schedule = useCallback(
    (value) => {
      cancel()
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        const { commit, getCommitted, getDraft } = latest.current
        // Another command (Enter, pins, history) reset the input in the meantime.
        if (getDraft() !== value) return
        const term = value.trim()
        const committed = getCommitted()
        if (term === committed) return
        const now = Date.now()
        const session = sessionRef.current
        const replace = session.term === committed && now - session.at < LIVE_SEARCH_SESSION_MS
        sessionRef.current = { term, at: now }
        commit(term, replace ? { history: 'replace' } : undefined)
      }, LIVE_SEARCH_DELAY_MS)
    },
    [cancel]
  )

  // Explicit submits start a new history entry for later typing.
  const submit = useCallback(
    (value) => {
      cancel()
      sessionRef.current = { term: null, at: 0 }
      latest.current.commit(value.trim())
    },
    [cancel]
  )

  return { schedule, submit, cancel }
}
