import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../../helpers/browser.js'

const video = (id, durationSec) => ({
  id,
  location_id: id * 10,
  path: `clip-${id}.mp4`,
  directory_id: 1,
  directory_path: '/videos',
  duration_sec: durationSec,
  tags: [],
})

test(
  'hovering a cover cycles and scrubs preview frames, caches them, and honours the settings',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.enable')
    await command('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.fixtureVideos = ${JSON.stringify([video(1, 1000), video(2, 0)])};
        window.fixtureJavVideos = ${JSON.stringify([video(7, 600)])}`,
    })
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    await waitFor(`document.querySelectorAll('.video-card').length === 2`)

    const coverRect = async (selector) =>
      JSON.parse(
        await evaluate(
          `JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`
        )
      )
    const moveTo = (x, y) => command('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    const preview = (scope) => `document.querySelector('${scope} .cover-frame-preview')`
    const first = '.video-card:nth-child(1) .video-card-cover'

    // Enter at the left edge: frames load one at a time from the entry position.
    const rect = await coverRect(first)
    await moveTo(rect.x + 2, rect.y + rect.height / 2)
    await waitFor(`${preview(first)}?.classList.contains('cover-frame-preview--active')`)
    await waitFor(`${preview(first)}.dataset.loaded === '10'`)
    const requests = await evaluate('window.previewRequests')
    assert.deepEqual(
      requests.map((request) => request.second),
      [50, 150, 250, 350, 450, 550, 650, 750, 850, 950]
    )
    assert.ok(requests.every((request) => request.id === 1 && request.location === '10'))
    assert.ok(await evaluate(`Boolean(${preview(first)}.querySelector('img'))`))

    // Moving sideways scrubs to the matching frame.
    await moveTo(rect.x + rect.width - 2, rect.y + rect.height / 2)
    await waitFor(`${preview(first)}.dataset.frameIndex === '9'`)
    await moveTo(rect.x + rect.width * 0.35, rect.y + rect.height / 2)
    await waitFor(`${preview(first)}.dataset.frameIndex === '3'`)
    // Resting resumes the slideshow.
    await waitFor(`${preview(first)}.dataset.frameIndex !== '3'`)

    // Leaving hides the frames; hovering again reuses the cached frames.
    await moveTo(5, 5)
    await waitFor(`!${preview(first)}.classList.contains('cover-frame-preview--active')`)
    assert.equal(await evaluate(`Boolean(${preview(first)}.querySelector('img'))`), false)
    await moveTo(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await waitFor(`${preview(first)}.dataset.loaded === '10'`)
    assert.equal(await evaluate('window.previewRequests.length'), 10)
    await moveTo(5, 5)

    // A video without a known duration has no preview.
    assert.equal(
      await evaluate(`Boolean(${preview('.video-card:nth-child(2) .video-card-cover')})`),
      false
    )

    // The display setting turns the preview off.
    await evaluate(
      `window.testStore.setState(state => ({ config: { ...state.config, video_hover_preview: false } }))`
    )
    await waitFor(`!${preview(first)}`)
    await moveTo(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(await evaluate('window.previewRequests.length'), 10)
    await moveTo(5, 5)

    // JAV cards preview their first playable video.
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=jav` })
    await waitFor(`document.querySelector('.jav-card .cover-frame-preview')`)
    const javRect = await coverRect('.jav-card .jav-card__cover')
    await moveTo(javRect.x + 2, javRect.y + javRect.height / 2)
    await waitFor(
      `document.querySelector('.jav-card .cover-frame-preview').dataset.loaded === '10'`
    )
    const javRequests = await evaluate('window.previewRequests')
    assert.ok(javRequests.every((request) => request.id === 7 && request.location === '70'))
    assert.equal(javRequests[0].second, 30)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)

test(
  'hovering a cover plays the server-built clip, scrubs it, and shows frames until it is ready',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.enable')
    await command('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.fixtureVideos = ${JSON.stringify([video(1, 1000), video(3, 800)])};
        window.hoverClipFixture = '/tests/fixtures/hover-clip.mp4'`,
    })
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    await waitFor(`document.querySelectorAll('.video-card').length === 2`)
    const coverRect = async (selector) =>
      JSON.parse(
        await evaluate(
          `JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`
        )
      )
    const moveTo = (x, y) => command('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    const first = '.video-card:nth-child(1) .video-card-cover'
    const preview = `document.querySelector('${first} .cover-frame-preview')`
    const clip = `${preview}.querySelector('video')`

    // A ready clip plays muted and looping; no frames are requested.
    const rect = await coverRect(first)
    await moveTo(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await waitFor(`${preview}.dataset.mode === 'clip'`)
    await waitFor(`${clip}.currentTime > 0.3 && !${clip}.paused`)
    assert.deepEqual(await evaluate(`[${clip}.muted, ${clip}.loop, ${clip}.duration > 9]`), [
      true,
      true,
      true,
    ])
    assert.deepEqual(await evaluate('window.hoverClipRequests'), [{ id: 1, location: '10' }])
    assert.equal(await evaluate('window.previewRequests.length'), 0)

    // Moving sideways scrubs the clip and the progress bar.
    await moveTo(rect.x + rect.width * 0.55, rect.y + rect.height / 2)
    await waitFor(
      `${clip}.currentTime >= 5.4 && ${clip}.currentTime < 7 && ['5', '6'].includes(${preview}.dataset.frameIndex)`
    )
    await moveTo(rect.x + 2, rect.y + rect.height / 2)
    await waitFor(`${clip}.currentTime < 1`)

    // Leaving stops it; hovering again reuses the downloaded clip.
    await moveTo(5, 5)
    await waitFor(`!${preview}.classList.contains('cover-frame-preview--active')`)
    assert.equal(await evaluate(`Boolean(${clip})`), false)
    await moveTo(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await waitFor(`${preview}.dataset.mode === 'clip'`)
    assert.equal(await evaluate('window.hoverClipRequests.length'), 1)
    await moveTo(5, 5)

    // While a clip is still being built, frames cycle; the clip takes over when it arrives.
    await evaluate(`window.holdHoverClip = true`)
    const second = '.video-card:nth-child(2) .video-card-cover'
    const secondPreview = `document.querySelector('${second} .cover-frame-preview')`
    const secondRect = await coverRect(second)
    await moveTo(secondRect.x + 2, secondRect.y + secondRect.height / 2)
    await waitFor(`${secondPreview}.dataset.mode === 'frames'`)
    await waitFor(`${secondPreview}.dataset.loaded === '10'`)
    assert.ok(await evaluate('window.previewRequests.every(request => request.id === 3)'))
    await evaluate('window.releaseHoverClip()')
    await waitFor(`${secondPreview}.dataset.mode === 'clip'`)
    await waitFor(`!${secondPreview}.querySelector('video').paused`)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
