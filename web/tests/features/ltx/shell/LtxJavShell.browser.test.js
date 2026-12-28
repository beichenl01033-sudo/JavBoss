import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../../helpers/browser.js'

test(
  'the LTX shell replaces the JAV list chrome and drives search, sorting, catalogue, filters and selection',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.enable')
    await command('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('javboss.ui-style', 'ltx'); window.fixtureScanFinishedAt = Date.UTC(2026, 11, 1, 8, 30)`,
    })
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=jav` })
    const header = `document.querySelector('.ltx-topbar')`
    const store = (key) => evaluate(`window.testStore.getState().${key}`)
    const button = (scope, text) =>
      `[...document.querySelectorAll('${scope} button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
    const segment = (text) =>
      `[...document.querySelectorAll('.ltx-segments button')].find(b => b.textContent.startsWith(${JSON.stringify(text)}))`
    const menuItem = (text) =>
      `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`
    await waitFor(
      `${header} && document.querySelector('.ltx-toolbar') && document.querySelector('.jav-card')`
    )

    // The default rail and top bar stay mounted but hidden; sticky offsets follow the LTX header.
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.side-tabs')).display`),
      'none'
    )
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.filter-topbar')).display`),
      'none'
    )
    assert.equal(
      await evaluate(
        `getComputedStyle(document.documentElement).getPropertyValue('--topbar-height').trim() === ${header}.getBoundingClientRect().height + 'px'`
      ),
      true
    )

    // Wide screens get seven columns unless display settings fix a count.
    assert.equal(
      await evaluate(
        `getComputedStyle(document.querySelector('.ltx-jav-grid')).gridTemplateColumns.split(' ').length`
      ),
      7
    )
    // The card swaps the centred play button for a bottom action bar.
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.jav-card__play-overlay')).display`),
      'none'
    )
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.jav-card__hover-bar button')].map(b => b.textContent.trim())`
      ),
      ['Play', 'Details']
    )
    await evaluate(`[...document.querySelectorAll('.jav-card__hover-bar button')][1].click()`)
    await waitFor(`document.querySelector('[role="dialog"]')`)
    await command('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    })
    await waitFor(`!document.querySelector('[role="dialog"]')`)

    // Idol rail: "All" and favourites rows, and the last library update.
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.ltx-rail-row')].map(b => [b.textContent.trim(), b.getAttribute('aria-current')])`
      ),
      [
        ['All', 'true'],
        ['Favorites', null],
      ]
    )
    assert.match(
      await evaluate(`document.querySelector('.ltx-rail-updated').textContent`),
      /^Updated 12\/01/
    )
    await evaluate(`window.testStore.getState().updateQuery({ javIdolIds: [7] })`)
    await waitFor(`!document.querySelector('.ltx-rail-row[aria-current]')`)
    await evaluate(`document.querySelector('.ltx-rail-row').click()`)
    await waitFor(
      `window.testStore.getState().javIdolIds.length === 0 && document.querySelector('.ltx-rail-row[aria-current]')`
    )

    // "/" focuses search; typing applies the search live.
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', code: 'Slash', text: '/' })
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: '/', code: 'Slash' })
    await waitFor(`document.activeElement === ${header}.querySelector('input')`)
    await command('Input.insertText', { text: 'ABC' })
    await waitFor(`new URLSearchParams(location.search).get('search') === 'ABC'`)

    await evaluate(`${button('.ltx-topbar', 'Rating')}.click()`)
    await waitFor(`window.testStore.getState().javTempSort === 'favorite_rating'`)
    assert.equal(
      await evaluate(`${button('.ltx-topbar', 'Rating')}.getAttribute('aria-pressed')`),
      'true'
    )
    await evaluate(`${button('.ltx-topbar', 'Rating')}.click()`)
    await waitFor(`window.testStore.getState().javTempSort === ''`)

    await evaluate(`document.querySelector('button[aria-label="Stock filter"]').click()`)
    await waitFor(menuItem('In stock'))
    await evaluate(`${menuItem('In stock')}.click()`)
    await waitFor(`window.testStore.getState().ltxLocal === 'with'`)

    await evaluate(`${segment('Pending')}.click()`)
    await waitFor(`window.testStore.getState().ltxCatalog === 'pending'`)
    assert.equal(await evaluate(`${segment('Pending')}.getAttribute('aria-pressed')`), 'true')

    await evaluate(
      `[...document.querySelectorAll('.ltx-toolbar button')].find(b => b.textContent.startsWith('Filter')).click()`
    )
    await waitFor(`document.querySelector('.ltx-filter-panel')`)
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.ltx-filter-panel h3')].map(h => h.textContent)`
      ),
      ['Directory', 'Highlights', 'Rating and tags', 'Active filters']
    )
    assert.equal(
      await evaluate(
        `Boolean(document.querySelector('.ltx-filter-panel select[aria-label="Highlight filter"]'))`
      ),
      true
    )
    await command('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    })
    await command('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    })
    await waitFor(`!document.querySelector('.ltx-filter-panel')`)

    await evaluate(
      `document.querySelector('.ltx-toolbar button[aria-label="Selection menu"]').click()`
    )
    await waitFor(menuItem('Select this page'))
    await evaluate(`${menuItem('Select this page')}.click()`)
    await waitFor(
      `${button('.ltx-toolbar', 'Clear')} && document.querySelector('.ltx-toolbar button[aria-label="Selection actions"]')`
    )
    assert.equal(
      await evaluate(
        `document.querySelector('.ltx-toolbar button[aria-label="Selection menu"]').textContent.trim()`
      ),
      '1 selected'
    )
    await evaluate(`${button('.ltx-toolbar', 'Clear')}.click()`)
    await waitFor(
      `document.querySelector('.ltx-toolbar button[aria-label="Selection menu"]').textContent.trim() === 'Select'`
    )

    // Other sections keep the default layout while the style stays on.
    await evaluate(`document.querySelector('button[aria-label="Switch section"]').click()`)
    await waitFor(menuItem('Idols'))
    await evaluate(`${menuItem('Idols')}.click()`)
    await waitFor(`window.testStore.getState().javTab === 'idol' && !${header}`)
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.side-tabs')).display`),
      'flex'
    )
    assert.equal(await evaluate(`document.documentElement.dataset.uiStyle`), 'ltx')
    assert.equal(await evaluate(`document.documentElement.dataset.ltxShell`), undefined)

    await evaluate(`document.querySelector('aside button[aria-label="JAV"]').click()`)
    await waitFor(header)
    await evaluate(`document.querySelector('button[aria-label="Leave LTX style"]').click()`)
    await waitFor(`!${header} && !document.documentElement.dataset.uiStyle`)
    assert.equal(
      await evaluate(`getComputedStyle(document.querySelector('.filter-topbar')).display`),
      'block'
    )
    assert.equal(await store('ltxCatalog'), 'pending')
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
