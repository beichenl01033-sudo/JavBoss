import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'default player hotkeys switch videos, toggle the playlist and mute, and the wheel changes volume',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/playerWindow.html` })
    await waitFor(`document.querySelector('#root > button')`)
    await evaluate(`{
      const wav = new Uint8Array(44 + 8000 * 60).fill(128);
      const header = new DataView(wav.buffer);
      const text = (at, value) => [...value].forEach((letter, i) => wav[at + i] = letter.charCodeAt(0));
      text(0, 'RIFF'); header.setUint32(4, wav.length - 8, true); text(8, 'WAVEfmt ');
      header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
      header.setUint32(24, 8000, true); header.setUint32(28, 8000, true);
      header.setUint16(32, 1, true); header.setUint16(34, 8, true);
      text(36, 'data'); header.setUint32(40, wav.length - 44, true);
      const mediaURL = URL.createObjectURL(new Blob([wav], {type:'audio/wav'}));
      window.fetch = async (input) => {
        const url = new URL(input, location.origin);
        if (url.pathname.endsWith('/streams')) return Response.json({location_id:11,
          preferred_kind:'direct', sources:[{kind:'direct',src:mediaURL,mime_type:'audio/wav'}]});
        return Response.json({session_id:'test'});
      };
      document.querySelector('#root > button').click();
    }`)
    const player = `document.querySelector('.video-js').player`
    const title = `document.querySelector('.player-header h2').textContent`
    const press = async (key) => {
      await command('Input.dispatchKeyEvent', { type: 'keyDown', key })
      await command('Input.dispatchKeyEvent', { type: 'keyUp', key })
    }
    const ready = `${player}?.readyState() > 0 && !document.querySelector('[data-player-loading]')`
    await waitFor(ready)
    assert.equal(await evaluate(title), 'First video')

    await press('PageDown')
    await waitFor(`${title} === 'Second video'`)
    await waitFor(ready)
    await press('PageDown')
    assert.equal(await evaluate(title), 'Second video')
    await press('PageUp')
    await waitFor(`${title} === 'First video'`)
    await waitFor(ready)

    await press('l')
    await waitFor(`!document.querySelector('#browser-playlist')`)
    await press('l')
    await waitFor(`document.querySelector('#browser-playlist')`)

    await evaluate(`${player}.muted(false)`)
    await press('m')
    assert.equal(await evaluate(`${player}.muted()`), true)
    await press('m')
    assert.equal(await evaluate(`${player}.muted()`), false)

    await evaluate(`${player}.volume(0.5)`)
    const center = await evaluate(`(() => {
      const rect = document.querySelector('.video-js').getBoundingClientRect();
      return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 3};
    })()`)
    const wheel = (deltaY) =>
      command('Input.dispatchMouseEvent', { type: 'mouseWheel', ...center, deltaX: 0, deltaY })
    await wheel(-100)
    await waitFor(`Math.abs(${player}.volume() - 0.55) < 1e-9`)
    // Touchpad-sized deltas accumulate into one notch before changing volume.
    await wheel(40)
    await wheel(40)
    assert.ok(Math.abs((await evaluate(`${player}.volume()`)) - 0.55) < 1e-9)
    await wheel(40)
    await waitFor(`Math.abs(${player}.volume() - 0.5) < 1e-9`)

    // Headless Chrome rejects fullscreen from a tab that is not in front.
    await command('Page.bringToFront')
    await press('Enter')
    await waitFor(`${player}.isFullscreen()`)
    await press('Enter')
    await waitFor(`!${player}.isFullscreen()`)

    await press('Escape')
    await waitFor(`!document.querySelector('.player-window')`)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
