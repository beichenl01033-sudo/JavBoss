import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../../helpers/browser.js'

const video = (id) => ({
  id,
  location_id: id,
  path: `clip-${id}.mp4`,
  directory_id: 1,
  directory_path: '/videos',
  tags: [],
})

test(
  'the LTX shell drives the video list: search, quick sorts, filters, selection and sort menu',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.enable')
    await command('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('javboss.ui-style', 'ltx'); window.fixtureVideos = ${JSON.stringify([video(1), video(2)])}`,
    })
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    const header = `document.querySelector('.ltx-topbar')`
    const button = (scope, text) =>
      `[...document.querySelectorAll('${scope} button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
    const menuItem = (text) =>
      `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
    await waitFor(`${header} && document.querySelector('.ltx-video-layout .video-card')`)

    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.side-tabs')).display`),
      'none'
    )
    assert.equal(await evaluate(`document.querySelectorAll('.video-card').length`), 2)
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('.ltx-bottom-pagination .pagination-waterfall')).position`
      ),
      'static'
    )
    assert.equal(
      await evaluate(`${header}.querySelector('input').getAttribute('placeholder')`),
      'Search filename'
    )
    // Work favourites do not apply to files.
    assert.equal(await evaluate(`Boolean(${button('.ltx-topbar', 'Favorites')})`), false)

    await evaluate(`${header}.querySelector('input').focus()`)
    await command('Input.insertText', { text: 'clip' })
    await waitFor(`window.testStore.getState().searchTerm === 'clip'`)
    // Active filters show inline in the toolbar, as on the LTX site.
    await waitFor(
      `[...document.querySelectorAll('.ltx-toolbar .ltx-active-filters .filter-chip')].some(c => c.textContent.includes('clip'))`
    )
    assert.equal(await evaluate(`window.testStore.getState().viewMode`), 'video')

    await evaluate(`${button('.ltx-topbar', 'Duration')}.click()`)
    await waitFor(`window.testStore.getState().videoTempSort === 'duration'`)
    assert.match(
      await evaluate(
        `document.querySelector('.ltx-topbar button[aria-label="Change current video sort"]').title`
      ),
      /^Duration/
    )
    await evaluate(`${button('.ltx-topbar', 'Duration')}.click()`)
    await waitFor(`window.testStore.getState().videoTempSort === ''`)

    await evaluate(
      `document.querySelector('.ltx-topbar button[aria-label="Change current video sort"]').click()`
    )
    await waitFor(`document.querySelector('.pagination-sort-menu')`)
    await evaluate(
      `[...document.querySelectorAll('.pagination-sort-option')].find(b => b.textContent.startsWith('Watch time')).click()`
    )
    await waitFor(`window.testStore.getState().videoTempSort === 'watched'`)

    await evaluate(
      `[...document.querySelectorAll('.ltx-toolbar button')].find(b => b.textContent.startsWith('Filter')).click()`
    )
    await waitFor(`document.querySelector('.ltx-filter-panel')`)
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.ltx-filter-panel h3')].map(h => h.textContent)`
      ),
      ['Directory', 'Highlights', 'Tags']
    )
    await evaluate(`${button('.ltx-filter-panel', 'Filter by tags')}.click()`)
    await waitFor(
      `!document.querySelector('.ltx-filter-panel') && document.querySelector('[role="dialog"]')`
    )
    await command('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    })
    await waitFor(`!document.querySelector('[role="dialog"]')`)

    await evaluate(
      `document.querySelector('.ltx-toolbar button[aria-label="Selection menu"]').click()`
    )
    await waitFor(menuItem('Select this page'))
    await evaluate(`${menuItem('Select this page')}.click()`)
    await waitFor(`window.testStore.getState().selectedVideoIds.size === 2`)
    assert.equal(
      await evaluate(
        `document.querySelector('.ltx-toolbar button[aria-label="Selection menu"]').textContent.trim()`
      ),
      '2 selected'
    )
    await evaluate(`${button('.ltx-toolbar', 'Clear')}.click()`)
    await waitFor(`window.testStore.getState().selectedVideoIds.size === 0`)

    // The section menu reaches the JAV list inside the same shell.
    await evaluate(`document.querySelector('button[aria-label="Switch section"]').click()`)
    await waitFor(menuItem('JAV'))
    await evaluate(`${menuItem('JAV')}.click()`)
    await waitFor(
      `window.testStore.getState().viewMode === 'jav' && document.querySelector('.ltx-jav-layout')`
    )

    // Phone widths fall back to the default layout until the shell has a mobile design.
    await command('Emulation.setDeviceMetricsOverride', {
      width: 600,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await waitFor(`!${header} && document.documentElement.dataset.ltxShell === undefined`)
    assert.equal(await evaluate(`document.documentElement.dataset.uiStyle`), 'ltx')
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
