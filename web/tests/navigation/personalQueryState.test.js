import assert from 'node:assert/strict'
import test from 'node:test'
import { createStore } from 'zustand/vanilla'
import { loadModules } from '../helpers/modules.js'

test('personal shared filters have one owner and survive every tab and history restoration', async (t) => {
  const [{ createAppState }, { navigationRoute }, urls, queries] = await loadModules(t, [
    'store.js',
    'navigation/queryState.js',
    'utils/urlState.js',
    'query/listQueries.js',
  ])
  let raw
  const store = createStore((set, get, api) => {
    raw = get
    return createAppState(set, get, api)
  })
  store.getState().setVideoDirectoryFilter({ directory_id: 7, path: "旅行/100%_fun's" })
  store.getState().setLtxFilters({ ltxLocal: 'with', ltxCatalog: 'confirmed' })
  store.getState().setHighlightFilter('without')
  const shared = store.getState().navigation.shared
  assert.equal(Object.hasOwn(store.getState().navigation.pages.video, 'directoryId'), false)
  assert.equal(Object.hasOwn(store.getState().navigation.pages.video, 'subdirectory'), false)
  for (const field of [
    'selectedDirectoryId',
    'videoDirectoryId',
    'videoSubdirectory',
    'ltxLocal',
    'ltxCatalog',
    'highlightOnly',
    'highlightExclude',
  ])
    assert.equal(Object.hasOwn(raw(), field), false, field)
  const writes = []
  store.getState().attachNavigation((snapshot) => writes.push(snapshot))
  for (const tab of ['video', 'list', 'idol', 'studio', 'series', 'list', 'video']) {
    store.getState().updateQuery({
      viewMode: tab === 'video' ? 'video' : 'jav',
      javTab: tab === 'video' ? 'list' : tab,
    })
    const state = store.getState()
    assert.deepEqual(state.navigation.shared, shared)
    const route = navigationRoute(state.navigation)
    const url = urls.buildUrlFromState(route, '/')
    const parsed = urls.parseUrlState(new URL(url, 'http://test').search)
    store.getState().setLtxFilters({ ltxLocal: 'without' })
    const before = writes.length
    store.getState().restoreNavigation(parsed, {})
    assert.equal(writes.length, before)
    assert.deepEqual(store.getState().navigation.shared, shared)
    for (const query of [
      queries.videoQuery,
      queries.javQuery,
      queries.idolQuery,
      queries.studioQuery,
      queries.seriesQuery,
    ]) {
      const value = query(store.getState())
      assert.equal(value.directoryId, 7)
      assert.equal(value.subdirectory, "旅行/100%_fun's")
      assert.equal(value.ltxLocal, 'with')
      assert.equal(value.ltxCatalog, 'confirmed')
    }
  }
  const oldRoute = navigationRoute(store.getState().navigation)
  store.getState().updateQuery({ videoDirectoryId: null })
  store.getState().restoreNavigation({ ...oldRoute, ...store.getState().navigation.shared }, {})
  assert.equal(store.getState().selectedDirectoryId, null)
  assert.equal(store.getState().videoSubdirectory, '')
})

test('personal filter chips participate in official pins without leaking into overlay state', async (t) => {
  const [{ createAppState }, { applyPinnedFilterRoute }, { parseUrlState }] = await loadModules(t, [
    'store.js',
    'navigation/pinnedFilterRoutes.js',
    'utils/urlState.js',
  ])
  const store = createStore(createAppState)
  store.getState().setLtxFilters({ ltxLocal: 'with', ltxCatalog: 'confirmed' })
  store.getState().setHighlightFilter('with')
  for (const key of ['ltx-local', 'ltx-catalog', 'highlights'])
    store.getState().toggleFilterPin(key)
  store
    .getState()
    .updateQuery({ ltxLocal: '', ltxCatalog: '', highlightOnly: false, highlightExclude: true })
  assert.equal(store.getState().ltxLocal, 'with')
  assert.equal(store.getState().highlightOnly, true)
  const restored = applyPinnedFilterRoute(parseUrlState('?view=video&page=7'), store.getState())
  assert.equal(restored.ltxCatalog, 'confirmed')
  assert.equal(restored.highlightOnly, true)
  assert.equal(restored.video.page, 1)
  store
    .getState()
    .updateQuery({ ltxLocal: '', ltxCatalog: '', highlightOnly: false }, { resetPins: true })
  assert.equal(store.getState().ltxLocal, '')
  assert.equal(store.getState().ltxCatalog, '')
  assert.equal(store.getState().highlightOnly, false)
})
