import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'automatic sync settings load, save interval and switch changes, and roll back failures',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    const settings = `document.querySelector('aside button[aria-label="Settings"]')`
    await waitFor(`${settings} && window.testStore.getState().config.video_page_size`)
    await evaluate(`{
      window.autoScanRequests = [];
      const originalFetch = window.fetch;
      window.fetch = async (input, init = {}) => {
        const path = new URL(input, location.origin).pathname;
        if (path === '/tools') return Response.json({ ffmpeg: { installed: true } });
        if (path === '/directories/auto-scan' && init.method === 'PATCH') {
          window.autoScanRequests.push(JSON.parse(init.body));
          if (window.failAutoScan) return Response.json({ error_en: 'Save failed' }, { status: 500 });
        }
        return originalFetch(input, init);
      };
      ${settings}.click();
    }`)
    const section = `document.querySelector('select[aria-label="Automatic sync interval"]')?.closest('section')`
    const toggle = `${section}.querySelector('input[type="checkbox"]')`
    const interval = `${section}.querySelector('select[aria-label="Automatic sync interval"]')`
    await waitFor(`${section} && ${toggle}.checked && !${toggle}.disabled`)
    assert.equal(await evaluate(`${interval}.value`), '60')
    assert.equal(
      await evaluate(`[...${interval}.options].map(o => o.textContent).join('|')`),
      'Every 15 minutes|Every 30 minutes|Every hour|Every 2 hours|Every 6 hours|Every 12 hours|Every 24 hours'
    )
    const choose = (value) =>
      evaluate(`(() => {
        const select = ${interval};
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '${value}');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
    await choose(30)
    await waitFor(`window.autoScanRequests.length === 1 && !${interval}.disabled`)
    assert.deepEqual(await evaluate('window.autoScanRequests[0]'), {
      enabled: true,
      interval_minutes: 30,
    })

    await evaluate(`${toggle}.click()`)
    await waitFor(
      `window.autoScanRequests.length === 2 && !${toggle}.checked && ${interval}.disabled`
    )
    assert.deepEqual(await evaluate('window.autoScanRequests[1]'), {
      enabled: false,
      interval_minutes: 30,
    })

    await evaluate(`window.failAutoScan = true; ${toggle}.click()`)
    await waitFor(`${section}.querySelector('[role="alert"]')?.textContent === 'Save failed'`)
    assert.equal(await evaluate(`${toggle}.checked`), false)
    assert.equal(await evaluate(`${interval}.value`), '30')
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
