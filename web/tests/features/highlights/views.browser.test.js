import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'highlight library shows view counts and ranks every highlight by views',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-highlight-views-test',
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    await waitFor(
      'window.testStore && window.testStore.getState().navigationReady && !window.testStore.getState().loading'
    )
    await evaluate(`(() => {
      const original = window.fetch;
      const day = 86400000;
      window.viewRequests = [];
      const video = {id:5,location_id:50,filename:'Ranked.mp4',highlight_count:2,duration_sec:600,directory_id:1};
      const row = (i) => ({video:{id:100+i,location_id:200+i,filename:'Clip '+i+'.mp4',duration_sec:300},time:i*10,label:'Mark '+i,number:1,count:40-i,last_viewed_at:new Date(Date.now()-day).toISOString()});
      window.fetch = async (input, init={}) => {
        const url = new URL(input, location.origin);
        window.viewRequests.push({url:url.pathname+url.search, body:init.body && JSON.parse(init.body)});
        if (url.pathname==='/videos') return Response.json({items:[video],total:1});
        if (url.pathname==='/videos/5/highlights') return Response.json({version:1,revision:'r',items:[{time:0,label:'Opening'},{time:60,label:'Finale'}],views:[{video_id:5,time:0,count:3,last_viewed_at:new Date(Date.now()-2*day).toISOString()}]});
        if (url.pathname==='/highlights/views') {
          const order = url.searchParams.get('order'), offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'));
          const all = order==='never' ? [{...row(0),count:0,last_viewed_at:null,label:'Unseen'}] : Array.from({length:30},(_,i)=>row(i));
          return Response.json({summary:{total_views:40,viewed_highlights:30,total_highlights:31},items:all.slice(offset,offset+limit),total:all.length});
        }
        if (url.pathname.endsWith('/preview')) return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"/>',{headers:{'Content-Type':'image/svg+xml'}});
        if (url.pathname==='/videos/playlist') return Response.json({count:1});
        return original(input, init);
      };
    })()`)
    const library = `document.querySelector('[role="dialog"][aria-label="Highlight library"]')`
    const views = `[...${library}.querySelectorAll('.highlight-moment__views')].map(e=>e.textContent)`
    const cards = `${library}.querySelectorAll('.highlight-ranking .highlight-moment')`
    const button = (text) =>
      `[...${library}.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(text)}))`

    await evaluate(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Highlight library').click()`
    )
    await waitFor(`${library} && ${library}.querySelectorAll('.highlight-moment').length===2`)
    assert.deepEqual(await evaluate(views), ['Viewed 3× · 2 d ago', 'Not viewed yet'])

    // The ranking covers the whole library and pages in 24s.
    await evaluate(`${button('Most viewed')}.click()`)
    await waitFor(`${cards}.length===24`)
    assert.match(
      await evaluate(`${library}.querySelector('.highlight-ranking__summary').textContent`),
      /^40 views · 30 of 31 highlights viewed/
    )
    assert.equal(
      await evaluate(`${cards}[0].querySelector('.highlight-moment__number').textContent`),
      '1'
    )
    assert.equal(
      await evaluate(`${cards}[0].querySelector('.highlight-moment__views').textContent`),
      'Viewed 40× · 1 d ago'
    )
    await evaluate(`${button('Load more (6 left)')}.click()`)
    await waitFor(`${cards}.length===30`)
    assert.ok(
      await evaluate(
        `window.viewRequests.some(r=>r.url==='/highlights/views?order=most&limit=24&offset=24')`
      )
    )

    await evaluate(`${button('Never viewed')}.click()`)
    await waitFor(`${cards}.length===1 && ${cards}[0].textContent.includes('Unseen')`)
    assert.equal(await evaluate(`${cards}[0].querySelector('.highlight-moment__number')`), null)

    // Playing from the ranking plays that highlight.
    await evaluate(`${cards}[0].querySelector('.highlight-moment__play').click()`)
    await waitFor(`window.viewRequests.some(r=>r.url==='/videos/playlist')`)
    const body = await evaluate(`window.viewRequests.find(r=>r.url==='/videos/playlist').body`)
    assert.deepEqual(body.items, [{ video_id: 100, location_id: 200, highlight_time: 0 }])

    await evaluate(`${button('By video')}.click()`)
    await waitFor(`${library}.querySelectorAll('.highlight-library__group').length===1`)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
