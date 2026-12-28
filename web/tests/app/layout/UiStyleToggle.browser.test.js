import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'the LTX style toggle restyles JAV cards, forces dark mode, persists and restores the default',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor, reloadPage } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=jav` })
    const toggle = `document.querySelector('.ui-style-toggle')`
    const card = `document.querySelector('.jav-card')`
    const display = (selector) => `getComputedStyle(${card}.querySelector('${selector}')).display`
    // The fixture serves no cover images, so the cover fails like a missing download.
    await waitFor(`${toggle} && ${card}?.querySelector('.jav-card__cover img[data-failed="true"]')`)
    const state = () =>
      evaluate(`({
        style: document.documentElement.dataset.uiStyle || '',
        dark: document.documentElement.classList.contains('dark'),
        pressed: ${toggle}.getAttribute('aria-pressed'),
        stored: localStorage.getItem('javboss.ui-style'),
        badge: ${card}.querySelector('.jav-card__code-badge') ? ${display('.jav-card__code-badge')} : 'absent',
        fallback: ${display('.jav-card__cover-fallback')},
        codeInTitle: ${display('.jav-card__code-text')},
      })`)

    assert.deepEqual(await state(), {
      style: '',
      dark: false,
      pressed: 'false',
      stored: null,
      badge: 'absent',
      fallback: 'none',
      codeInTitle: 'block',
    })
    assert.equal(await evaluate(`${toggle}.textContent.trim()`), 'LTX')
    assert.equal(await evaluate(`${toggle}.getAttribute('aria-label')`), 'LTX style')

    await evaluate(`${toggle}.click()`)
    await waitFor(`document.documentElement.dataset.uiStyle === 'ltx'`)
    const ltx = {
      style: 'ltx',
      dark: true,
      pressed: 'true',
      stored: 'ltx',
      badge: 'flex',
      fallback: 'flex',
      codeInTitle: 'none',
    }
    assert.deepEqual(await state(), ltx)
    assert.equal(
      await evaluate(`${card}.querySelector('.jav-card__code-badge').textContent`),
      'ABC-001'
    )
    assert.equal(
      await evaluate(`${card}.querySelector('.jav-card__cover-fallback').textContent`),
      'ABC-001'
    )
    assert.equal(
      await evaluate(`getComputedStyle(${card}.querySelector('.jav-card__cover img')).visibility`),
      'hidden'
    )

    await reloadPage()
    await waitFor(`${toggle} && ${card}?.querySelector('.jav-card__cover img[data-failed="true"]')`)
    assert.deepEqual(await state(), ltx)

    await evaluate(`${toggle}.click()`)
    await waitFor(`!document.documentElement.dataset.uiStyle`)
    assert.deepEqual(await state(), {
      style: '',
      dark: false,
      pressed: 'false',
      stored: 'default',
      badge: 'absent',
      fallback: 'none',
      codeInTitle: 'block',
    })
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
