import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../helpers/browser.js'

test(
  'personal filters combine with official tag pins and constrain bulk selection',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor, reloadPage } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-personal-filter-pins-test',
    })
    await command('Page.navigate', {
      url: `${origin}/tests/fixtures/app.html?view=video&directory_id=1&subdirectory=clips&ltx_local=with&ltx_catalog=confirmed&highlight_only=1&tag_ids=11`,
    })
    await waitFor(
      `window.testStore?.getState().navigationReady && !window.testStore.getState().loading`
    )
    await evaluate(`(() => {
      const original = window.fetch;
      window.bulkQueries = [];
      const rows = [1,2].map(id => ({id, location_id:id, directory_id:1,
        filename:'ABC-00'+id+'_LTX.mp4', path:'clips/ABC-00'+id+'_LTX.mp4',
        tags:[{id:11,name:'Pinned tag'}], highlight_count:1}));
      window.fetch = (input, init) => {
        const url = new URL(input, location.origin);
        if (url.pathname !== '/videos') return original(input,init);
        window.bulkQueries.push(url.search);
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        return Promise.resolve(Response.json({items:rows.slice(offset,offset+limit),total:2}));
      };
      window.testStore.setState({tags:[{id:11,name:'Pinned tag'}], pageSize:1});
      window.testStore.getState().loadVideos({force:true});
    })()`)
    await waitFor(
      `document.querySelectorAll('.video-card').length===1 && !window.testStore.getState().loading`
    )
    await evaluate(`document.querySelector('.video-card input[type="checkbox"]').click()`)
    await waitFor(`document.querySelector('button[aria-label="Selection menu"]')`)
    await evaluate(`document.querySelector('button[aria-label="Selection menu"]').click()`)
    const selectAll = `[...document.querySelectorAll('[role="menuitem"]')].find(button=>button.textContent==='Select all pages')`
    await waitFor(selectAll)
    await evaluate(`${selectAll}.click()`)
    await waitFor(`window.testStore.getState().selectedVideoIds.size===2`)
    const requests = await evaluate('window.bulkQueries')
    assert.ok(requests.some((query) => new URLSearchParams(query).get('limit') === '2'))
    for (const query of requests) {
      const params = new URLSearchParams(query)
      for (const [key, value] of Object.entries({
        directory_id: '1',
        subdirectory: 'clips',
        ltx_local: 'with',
        ltx_catalog: 'confirmed',
        highlight_only: '1',
        tag_ids: '11',
      }))
        assert.equal(params.get(key), value, query)
    }
    for (const label of ['With LTX', 'LTX confirmed', 'With highlights']) {
      const pin = `document.querySelector('button[aria-label=${JSON.stringify(`Pin filter ${label}`)}]')`
      await waitFor(pin)
      await evaluate(`${pin}.click()`)
      await waitFor(`${pin}.getAttribute('aria-pressed')==='true'`)
    }
    await evaluate(
      `[...document.querySelectorAll('.filter-clear-button')].find(button=>button.textContent==='Clear').click()`
    )
    await waitFor(`window.testStore.getState().videoTagIds.length===0`)
    assert.equal(await evaluate('window.testStore.getState().ltxLocal'), 'with')
    assert.equal(await evaluate('window.testStore.getState().highlightOnly'), true)
    await reloadPage()
    await waitFor(
      `window.testStore?.getState().navigationReady && document.querySelector('button[aria-label="Pin filter With LTX"][aria-pressed="true"]')`
    )
    assert.equal(await evaluate('window.testStore.getState().ltxCatalog'), 'confirmed')
    assert.equal(await evaluate('window.testStore.getState().videoSubdirectory'), 'clips')
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)

test(
  'changing a shared filter invalidates cached tab pagination and scroll',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-personal-filter-tab-scope-test',
    })
    await command('Page.navigate', {
      url: `${origin}/tests/fixtures/app.html?view=video&directory_id=1&subdirectory=clips&ltx_local=with`,
    })
    await waitFor(
      `window.testStore?.getState().navigationReady && !window.testStore.getState().loading`
    )
    await evaluate(`document.querySelector('main').style.minHeight='3200px'`)
    const tab = async (label) => {
      await evaluate(`document.querySelector('aside button[aria-label="${label}"]').click()`)
      await waitFor(
        `document.querySelector('aside button[aria-label="${label}"][aria-current="page"]') && !window.testStore.getState().loading && !window.testStore.getState().javLoading`
      )
    }
    await tab('JAV')
    for (const change of [
      `setLtxFilters({ltxLocal:'without'})`,
      `setVideoDirectoryFilter({directory_id:1,path:'new'})`,
      `setHighlightFilter('without')`,
    ]) {
      await evaluate(`window.testStore.setState({javPage:4})`)
      await waitFor(`new URLSearchParams(location.search).get('page')==='4'`)
      await evaluate(`window.scrollTo(0,600)`)
      await waitFor(`window.scrollY===600`)
      await tab('Video')
      await evaluate(`window.testStore.getState().${change}`)
      await tab('JAV')
      await waitFor(`window.testStore.getState().javPage===1 && window.scrollY===0`)
    }
    assert.equal(await evaluate('window.testStore.getState().ltxLocal'), 'without')
    assert.equal(await evaluate('window.testStore.getState().videoSubdirectory'), 'new')
    assert.equal(await evaluate('window.testStore.getState().highlightExclude'), true)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
