import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'rotation follows the video, swaps the picture box sideways and rolls back failed saves',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/playerWindow.html?rotation` })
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
      window.rotationSaves = [];
      window.fetch = async (input, init = {}) => {
        const url = new URL(input, location.origin);
        if (url.pathname.endsWith('/streams')) return Response.json({location_id:11,
          preferred_kind:'direct', sources:[{kind:'direct',src:mediaURL,mime_type:'audio/wav'}]});
        if (url.pathname.endsWith('/rotation')) {
          const body = JSON.parse(init.body);
          window.rotationSaves.push([url.pathname, body.rotation]);
          if (window.failRotation) return Response.json({error:'failed'}, {status: 500});
          return Response.json(body);
        }
        return Response.json({session_id:'test'});
      };
      document.querySelector('#root > button').click();
    }`)
    const player = `document.querySelector('.video-js').player`
    const rotation = `document.querySelector('.video-js').dataset.rotation`
    const title = `document.querySelector('.player-header h2').textContent`
    const notice = `document.querySelector('.player-notice')?.textContent`
    const ready = `${player}?.readyState() > 0 && !document.querySelector('[data-player-loading]')`
    const press = async (key) => {
      await command('Input.dispatchKeyEvent', { type: 'keyDown', key })
      await command('Input.dispatchKeyEvent', { type: 'keyUp', key })
    }
    const techBox = () =>
      evaluate(`(() => {
        const root = document.querySelector('.video-js');
        const tech = root.querySelector('.vjs-tech');
        const style = getComputedStyle(tech);
        return { width: parseFloat(style.width), height: parseFloat(style.height),
          rootWidth: root.clientWidth, rootHeight: root.clientHeight, transform: style.transform };
      })()`)
    await waitFor(ready)
    assert.equal(await evaluate(rotation), '0')
    assert.equal((await techBox()).transform, 'none')

    await press('r')
    await waitFor(`${rotation} === '90' && ${notice} === 'Rotation: 90°'`)
    const sideways = await techBox()
    assert.ok(Math.abs(sideways.width - sideways.rootHeight) < 1, JSON.stringify(sideways))
    assert.ok(Math.abs(sideways.height - sideways.rootWidth) < 1, JSON.stringify(sideways))
    assert.notEqual(sideways.transform, 'none')

    const button = `document.querySelector('.vjs-control-bar .vjs-javboss-rotate')`
    assert.equal(await evaluate(`${button}.title || ${button}.textContent.trim()`), 'Rotate')
    await evaluate(`${button}.click()`)
    await waitFor(`${rotation} === '180' && window.rotationSaves.length === 2`)
    assert.deepEqual(await evaluate('window.rotationSaves'), [
      ['/videos/1/rotation', 90],
      ['/videos/1/rotation', 180],
    ])

    await press('PageDown')
    await waitFor(`${title} === 'Second video'`)
    await waitFor(ready)
    assert.equal(await evaluate(rotation), '270')
    await press('PageUp')
    await waitFor(`${title} === 'First video'`)
    await waitFor(ready)
    assert.equal(await evaluate(rotation), '180')

    await evaluate('window.failRotation = true')
    await press('r')
    await waitFor(`window.rotationSaves.length === 3`)
    await waitFor(`${rotation} === '180' && ${notice} === 'Could not save rotation'`)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
