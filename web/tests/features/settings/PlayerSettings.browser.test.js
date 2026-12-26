import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'player shortcut settings bind the mouse wheel and save actions without amounts',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/playerSettings.html` })
    const button = (label) =>
      `[...document.querySelectorAll('button')].find((button) => button.textContent === '${label}')`
    await waitFor(button('Add shortcut'))
    await evaluate(`${button('Add shortcut')}.click()`)
    await waitFor(`document.querySelectorAll('input[readonly]').length === 2`)

    const keyInput = `document.querySelectorAll('input[readonly]')[1]`
    const center = await evaluate(`(() => {
      const input = ${keyInput};
      input.focus();
      const rect = input.getBoundingClientRect();
      return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
    })()`)
    await command('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      ...center,
      deltaX: 0,
      deltaY: -100,
    })
    await waitFor(`${keyInput}.value === 'Wheel up'`)

    const actions = await evaluate(
      `[...document.querySelectorAll('select')[1].options].map((option) => option.value)`
    )
    assert.deepEqual(actions, [
      'seek',
      'volume',
      'screenshot',
      'playlist_prev',
      'playlist_next',
      'fullscreen',
      'mute',
      'toggle_playlist',
      'locate_current',
      'add_highlight',
      'toggle_highlights',
      'rotate',
    ])
    await evaluate(`(() => {
      const select = document.querySelectorAll('select')[1];
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'toggle_playlist');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    // Actions without an amount hide the number field.
    await waitFor(`document.querySelectorAll('input[type="number"]').length === 1`)

    await evaluate(`${button('Save')}.click()`)
    await waitFor('window.savedHotkeys')
    assert.deepEqual(await evaluate('window.savedHotkeys'), [
      { key: 'a', action: 'seek', amount: -1 },
      { key: 'WheelUp', action: 'toggle_playlist', amount: 0 },
    ])
  }
)
