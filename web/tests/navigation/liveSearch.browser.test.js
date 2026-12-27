import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../helpers/browser.js'

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test(
  'search applies while typing, keeps one history entry per typing session and handles IME and Enter',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    const input = `document.querySelector('.filter-search input')`
    await waitFor(`${input} && window.requests.some(r => r.url.startsWith('/videos?'))`)
    const search = (key = 'search') =>
      evaluate(`new URLSearchParams(location.search).get('${key}')`)
    const requested = (endpoint, term) =>
      `window.requests.some(r => r.url.startsWith('${endpoint}?') && new URL(r.url, location.origin).searchParams.get('search') === ${JSON.stringify(term)})`
    const type = async (text) => {
      await evaluate(`${input}.focus()`)
      await command('Input.insertText', { text })
    }
    const clearInput = async () => {
      await evaluate(`${input}.select()`)
      await command('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      })
      await command('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      })
    }
    const startLength = await evaluate('history.length')

    await type('mov')
    assert.equal(await search(), null)
    await waitFor(
      `new URLSearchParams(location.search).get('search') === 'mov' && ${requested('/videos', 'mov')}`
    )
    await type('ie')
    await waitFor(
      `new URLSearchParams(location.search).get('search') === 'movie' && ${requested('/videos', 'movie')}`
    )
    assert.equal(await evaluate('history.length'), startLength + 1)

    // A trailing space neither trims the draft nor starts another query.
    const requestCount = await evaluate('window.requests.length')
    await type(' ')
    await pause(800)
    assert.equal(await evaluate(`${input}.value`), 'movie ')
    assert.equal(await search(), 'movie')
    assert.equal(
      await evaluate(
        `window.requests.slice(${requestCount}).filter(r => r.url.startsWith('/videos?')).length`
      ),
      0
    )

    // Clearing the box returns to all videos within the same history entry.
    await clearInput()
    await waitFor(`!new URLSearchParams(location.search).has('search') && ${input}.value === ''`)
    assert.equal(await evaluate('history.length'), startLength + 1)

    // Pinyin being composed is not searched; the composed text is.
    await evaluate(`${input}.focus()`)
    await command('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
    await pause(800)
    assert.equal(await search(), null)
    await command('Input.insertText', { text: '中' })
    await waitFor(`new URLSearchParams(location.search).get('search') === '中'`)
    await clearInput()
    await waitFor(`!new URLSearchParams(location.search).has('search')`)

    // Enter applies immediately, before the typing pause elapses.
    await type('abc')
    await command('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    })
    await command('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    })
    await waitFor(`new URLSearchParams(location.search).get('search') === 'abc'`)
    await clearInput()
    await waitFor(`!new URLSearchParams(location.search).has('search')`)

    // The JAV list uses its own committed search.
    await evaluate(`document.querySelector('aside button[aria-label="JAV"]').click()`)
    await waitFor(`new URLSearchParams(location.search).get('view') === 'jav' && ${input}`)
    await type('ABC')
    await waitFor(
      `window.testStore.getState().javSearchTerm === 'ABC' && ${requested('/jav', 'ABC')}`
    )
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
