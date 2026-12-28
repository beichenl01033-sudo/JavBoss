import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../helpers/browser.js'

test(
  'visual highlight library preserves scope, lazily loads frames and starts cross-page queues',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-highlight-library-test',
    })
    await command('Page.navigate', {
      url: `${origin}/tests/fixtures/app.html?view=video&directory_id=1&ltx_local=with`,
    })
    await waitFor(
      'window.testStore && window.testStore.getState().navigationReady && !window.testStore.getState().loading'
    )
    await evaluate(`(() => {
      const original = window.fetch;
      window.libraryRequests = [];
      window.previewActive = 0; window.previewPeak = 0;
      window.libraryVideos = Array.from({length:9},(_,i)=>({id:10+i,location_id:110+i,filename:'Movie '+(10+i)+'_LTX.mp4',highlight_count:3,duration_sec:300,directory_id:1,directory:{id:1,path:'/videos'}}));
      window.libraryMarks = {version:1,revision:'revision',items:[{time:0,label:'Opening'},{time:60,label:'Favorite scene'},{time:120,label:'Finale'}]};
      window.fetch = async (input,init={})=>{
        const url=new URL(input,location.origin);
        window.libraryRequests.push({url:url.pathname+url.search,body:init.body&&JSON.parse(init.body)});
        if(url.pathname==='/videos') {
          const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||25);
          return Response.json({items:window.libraryVideos.slice(offset,offset+limit),total:9});
        }
        if(url.pathname==='/jav') return Response.json({items:[{id:1,code:'TEST-001',title:'Test work',videos:window.libraryVideos.slice(0,2)}],total:1});
        if(url.pathname.startsWith('/videos/') && url.pathname.endsWith('/highlights')) return Response.json(window.libraryMarks);
        if(url.pathname.endsWith('/preview')) {
          window.previewActive++; window.previewPeak=Math.max(window.previewPeak,window.previewActive);
          await new Promise(resolve=>setTimeout(resolve,40)); window.previewActive--;
          return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#6583a1"/></svg>',{headers:{'Content-Type':'image/svg+xml'}});
        }
        if(url.pathname==='/videos/playlist') return Response.json(JSON.parse(init.body).layout==='grid'?{count:27,tiles:4}:{count:27});
        return original(input,init);
      };
    })()`)
    const library = `document.querySelector('[role="dialog"][aria-label="Highlight library"]')`
    const open = `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Highlight library').click()`
    const originalURL = await evaluate('location.href')
    await evaluate(open)
    await waitFor(
      `${library} && ${library}.querySelectorAll('.highlight-library__group').length===8`
    )
    await waitFor(`${library}.querySelector('.highlight-frame img')?.naturalWidth > 0`)
    assert.equal(await evaluate('window.previewPeak'), 2)
    assert.equal(await evaluate(`${library}.querySelectorAll('.highlight-moment').length`), 24)
    await evaluate(`${library}.querySelector('.highlight-moment__play').click()`)
    await waitFor(`window.libraryRequests.some(r=>r.url==='/videos/playlist')`)
    let body = await evaluate(
      `window.libraryRequests.filter(r=>r.url==='/videos/playlist').at(-1).body`
    )
    assert.equal(body.items[0].highlight_time, 0)
    assert.equal(body.preview_seconds, 0)
    // Select a mark in the second video. Its position must remain independent
    // from the selected point's offset inside the expanded MPV playlist.
    await waitFor(`!${library}.querySelector('.highlight-library__primary').disabled`)
    await evaluate(
      `${library}.querySelectorAll('.highlight-library__group')[1].querySelectorAll('.highlight-moment')[1].querySelector('.highlight-library__text-button').click()`
    )
    await waitFor(`window.libraryRequests.filter(r=>r.url==='/videos/playlist').length===2`)
    body = await evaluate(
      `window.libraryRequests.filter(r=>r.url==='/videos/playlist').at(-1).body`
    )
    assert.equal(body.items.length, 9)
    assert.equal(body.start_index, 1)
    assert.equal(body.items[1].highlight_time, 60)
    assert.equal(body.preview_seconds, 30)
    assert.equal(body.layout, undefined)
    // The grid entry plays the whole scope in four windows with the same options.
    await waitFor(`!${library}.querySelector('.highlight-library__primary').disabled`)
    await evaluate(
      `[...${library}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Play in grid').click()`
    )
    await waitFor(`window.libraryRequests.filter(r=>r.url==='/videos/playlist').length===3`)
    body = await evaluate(
      `window.libraryRequests.filter(r=>r.url==='/videos/playlist').at(-1).body`
    )
    assert.equal(body.layout, 'grid')
    assert.equal(body.items.length, 9)
    assert.equal(body.start_index, 0)
    assert.equal(body.preview_seconds, 30)
    await waitFor(
      `${library}.querySelector('[role="status"]')?.textContent.includes('4-window grid')`
    )
    const queries = await evaluate(
      `window.libraryRequests.filter(r=>r.url.startsWith('/videos?')).map(r=>r.url)`
    )
    for (const url of queries) {
      const params = new URL(url, origin).searchParams
      assert.equal(params.get('directory_id'), '1')
      assert.equal(params.get('ltx_local'), 'with')
      assert.equal(params.get('highlight_only'), '1')
    }
    await evaluate(`(() => {
      window.firstLoadedGroup=${library}.querySelector('.highlight-library__group');
      window.firstLoadedFrame=window.firstLoadedGroup.querySelector('img').src;
      const body=${library}.querySelector('.highlight-library__body');
      body.scrollTop=body.scrollHeight;
      window.libraryScrollTop=body.scrollTop;
    })()`)
    await waitFor(
      `${library}.querySelectorAll('.highlight-library__group').length===9 && ${library}.textContent.includes('Movie 18')`
    )
    assert.equal(
      await evaluate(
        `${library}.querySelector('.highlight-library__group')===window.firstLoadedGroup`
      ),
      true
    )
    assert.equal(
      await evaluate(
        `${library}.querySelector('.highlight-frame img').src===window.firstLoadedFrame`
      ),
      true
    )
    assert.ok(
      await evaluate(
        `Math.abs(${library}.querySelector('.highlight-library__body').scrollTop-window.libraryScrollTop)<2`
      )
    )
    assert.equal(await evaluate(`${library}.querySelector('nav')===null`), true)
    assert.equal(
      await evaluate(
        `window.libraryRequests.filter(r=>r.url.startsWith('/videos?')&&new URL(r.url,location.origin).searchParams.get('limit')==='8'&&new URL(r.url,location.origin).searchParams.get('offset')==='8').length`
      ),
      1
    )
    // Refresh reconciles the loaded prefix, rather than returning to eight videos.
    await evaluate(`window.dispatchEvent(new Event('javboss-highlights-changed'))`)
    await waitFor(
      `${library}.querySelector('.highlight-library__body').getAttribute('aria-busy')==='false'`
    )
    assert.equal(
      await evaluate(`${library}.querySelectorAll('.highlight-library__group').length`),
      9
    )
    assert.equal(
      await evaluate(
        `${library}.querySelector('.highlight-library__group')===window.firstLoadedGroup`
      ),
      true
    )
    assert.equal(await evaluate('location.href'), originalURL)
    // Phone-sized layouts must not overflow horizontally.
    await command('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await evaluate(`document.documentElement.classList.add('dark')`)
    assert.ok(await evaluate(`${library}.scrollWidth <= ${library}.clientWidth`))
    await evaluate(
      `${library}.querySelector('button[aria-label="Close highlight library"]').click()`
    )
    await waitFor(`!${library}`)
    assert.equal(await evaluate('location.href'), originalURL)
    assert.equal(await evaluate('window.testStore.getState().highlightOnly'), false)
    // Browsing remains possible when MPV is unavailable, including from a JAV scope.
    await evaluate(
      `window.testStore.setState({viewMode:'jav',javTab:'list',config:{...window.testStore.getState().config,mpv_enabled:'false'}})`
    )
    await waitFor(`document.querySelector('.jav-card')`)
    await evaluate(open)
    await waitFor(
      `${library} && ${library}.querySelectorAll('.highlight-library__group').length===2`
    )
    assert.equal(
      await evaluate(`${library}.querySelector('.highlight-library__primary').disabled`),
      true
    )
    assert.equal(
      await evaluate(`${library}.querySelector('.highlight-library__code').textContent`),
      'TEST-001'
    )
    await evaluate(
      `${library}.querySelector('button[aria-label="Close highlight library"]').click()`
    )
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)

test(
  'infinite highlight loading retains content on failure, retries once, refreshes its range and aborts on close',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-highlight-infinite-test',
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    await waitFor(
      'window.testStore && window.testStore.getState().navigationReady && !window.testStore.getState().loading'
    )
    await evaluate(`(() => {
      const original=window.fetch;
      window.infiniteVideos=Array.from({length:9},(_,i)=>({id:10+i,filename:'Infinite '+(10+i)+'.mp4',highlight_count:1}));
      window.infiniteMode='failMore'; window.moreCalls=0; window.infiniteBody=null;
      window.fetch=async(input,init={})=>{
        const url=new URL(input,location.origin);
        if(url.pathname==='/videos') {
          const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||25);
          if(window.infiniteMode==='refreshError') return Response.json({error_en:'Refresh failed'},{status:500});
          if(limit===8 && offset===8) {
            window.moreCalls++;
            if(window.infiniteMode==='failMore') return Response.json({error_en:'More failed'},{status:500});
            if(window.infiniteMode==='pending') return new Promise(resolve=>{window.resolveMore=()=>resolve(Response.json({items:window.infiniteVideos.slice(offset,offset+limit),total:window.infiniteVideos.length}))});
          }
          if(limit===8 && offset===16 && window.infiniteMode==='closePending') {
            window.closingRequestStarted=true;
            return new Promise(resolve=>{
              window.resolveClosedRequest=()=>resolve(Response.json({items:[{id:999,filename:'Stale',highlight_count:1}],total:17}));
              init.signal.addEventListener('abort',()=>{window.closingRequestAborted=true},{once:true});
            });
          }
          return Response.json({items:window.infiniteVideos.slice(offset,offset+limit),total:window.infiniteVideos.length});
        }
        if(url.pathname.startsWith('/videos/')&&url.pathname.endsWith('/highlights')) return Response.json({version:1,revision:'r',items:[{time:0,label:'Opening'}]});
        if(url.pathname.endsWith('/preview')) return Response.json({error_en:'Frame unavailable'},{status:503});
        if(url.pathname==='/videos/playlist') {window.infiniteBody=JSON.parse(init.body);return Response.json({count:window.infiniteVideos.length})}
        return original(input,init);
      };
    })()`)
    const library = `document.querySelector('[role="dialog"][aria-label="Highlight library"]')`
    const scroll = `(() => {const body=${library}.querySelector('.highlight-library__body');body.scrollTop=body.scrollHeight;})()`
    const refresh = `[...${library}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Refresh').click()`
    await evaluate(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Highlight library').click()`
    )
    await waitFor(`${library}?.querySelectorAll('.highlight-library__group').length===8`)
    await evaluate(scroll)
    await waitFor(`${library}.querySelector('.highlight-library__load-error')`)
    assert.equal(
      await evaluate(`${library}.querySelectorAll('.highlight-library__group').length`),
      8
    )
    assert.equal(await evaluate('window.moreCalls'), 1)
    await evaluate(
      `window.infiniteMode='pending'; const retry=[...${library}.querySelectorAll('button')].find(b=>b.textContent==='Retry loading');retry.click();retry.click();`
    )
    await waitFor('window.resolveMore')
    assert.equal(await evaluate('window.moreCalls'), 2)
    await evaluate(`window.infiniteMode='valid';window.resolveMore()`)
    await waitFor(`${library}.querySelectorAll('.highlight-library__group').length===9`)
    await evaluate(`window.infiniteMode='refreshError'; ${refresh}`)
    await waitFor(
      `${library}.querySelector('[role="alert"]')?.textContent.includes('Refresh failed')`
    )
    assert.equal(
      await evaluate(`${library}.querySelectorAll('.highlight-library__group').length`),
      9
    )
    await evaluate(`window.infiniteMode='valid';${refresh}`)
    await waitFor(
      `${library}.querySelector('.highlight-library__body').getAttribute('aria-busy')==='false' && !${library}.querySelector('[role="alert"]')`
    )
    assert.equal(
      await evaluate(`${library}.querySelectorAll('.highlight-library__group').length`),
      9
    )
    await evaluate(
      `${library}.querySelectorAll('.highlight-library__group')[8].querySelector('.highlight-moment__caption button').click()`
    )
    await waitFor('window.infiniteBody')
    assert.equal(await evaluate('window.infiniteBody.start_index'), 8)
    assert.equal(await evaluate('window.infiniteBody.items[8].highlight_time'), 0)
    await waitFor(`!${library}.querySelector('.highlight-library__primary').disabled`)
    await evaluate(
      `window.infiniteMode='closePending';window.infiniteVideos=Array.from({length:17},(_,i)=>({id:10+i,filename:'Infinite '+(10+i)+'.mp4',highlight_count:1}));${refresh}`
    )
    await waitFor(
      `${library}.querySelectorAll('.highlight-library__group').length===16 && ${library}.querySelector('.highlight-library__body').getAttribute('aria-busy')==='false'`
    )
    await evaluate(scroll)
    await waitFor('window.closingRequestStarted')
    await evaluate(
      `${library}.querySelector('button[aria-label="Close highlight library"]').click()`
    )
    await waitFor(`!${library} && window.closingRequestAborted`)
    await evaluate('window.resolveClosedRequest()')
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)

test(
  'highlight library exposes empty/error/retry states and cancels playback collection on close',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t, {
      cacheDir: 'node_modules/.vite-highlight-library-errors-test',
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=video` })
    await waitFor(
      'window.testStore && window.testStore.getState().navigationReady && !window.testStore.getState().loading'
    )
    await evaluate(`(() => {
      const original=window.fetch;
      window.libraryMode='empty'; window.frameAttempts=0; window.queueCanceled=false; window.playlistCalls=0;
      window.fetch=async(input,init={})=>{
        const url=new URL(input,location.origin);
        if(url.pathname==='/videos') {
          if(window.libraryMode==='error') return Response.json({error_en:'Library unavailable'},{status:500});
          if(window.libraryMode==='pending' && url.searchParams.get('limit')==='200') {
            window.queueWaiting=true;
            return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>{window.queueCanceled=true;reject(new DOMException('Aborted','AbortError'))},{once:true}));
          }
          return Response.json({items:window.libraryMode==='empty'?[]:[{id:10,filename:'Example.mp4',highlight_count:1}],total:window.libraryMode==='empty'?0:1});
        }
        if(url.pathname==='/videos/10/highlights') return Response.json({version:1,revision:'r',items:[{time:0,label:'Opening'}]});
        if(url.pathname==='/videos/10/preview') {
          window.frameAttempts++;
          return Response.json({error_en:'Drive offline'},{status:503});
        }
        if(url.pathname==='/videos/playlist') { window.playlistCalls++; return Response.json({count:1}); }
        return original(input,init);
      };
    })()`)
    const library = `document.querySelector('[role="dialog"][aria-label="Highlight library"]')`
    await evaluate(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Highlight library').click()`
    )
    await waitFor(`${library}?.textContent.includes('No highlights in this scope yet')`)
    assert.equal(
      await evaluate(`${library}.querySelector('.highlight-library__primary').disabled`),
      true
    )
    await evaluate(
      `window.libraryMode='error'; [...${library}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Refresh').click()`
    )
    await waitFor(
      `${library}.querySelector('[role="alert"]')?.textContent.includes('Library unavailable')`
    )
    await evaluate(
      `window.libraryMode='valid'; [...${library}.querySelectorAll('button')].find(b=>b.textContent==='Try again').click()`
    )
    await waitFor(`${library}.querySelector('.highlight-frame__retry')`)
    await evaluate(`${library}.querySelector('.highlight-frame__retry').click()`)
    await waitFor(`window.frameAttempts===2`)
    // Metadata management remains available even when the source cannot be read.
    await evaluate(`${library}.querySelector('.highlight-library__group-heading button').click()`)
    const manager = `document.querySelector('[role="dialog"][aria-label="Highlights"]')`
    await waitFor(`${manager}?.textContent.includes('Opening')`)
    await evaluate(`${manager}.querySelector('button[aria-label="Close highlights"]').click()`)
    await waitFor(`!${manager}`)
    await evaluate(
      `window.libraryMode='pending'; ${library}.querySelector('.highlight-library__primary').click()`
    )
    await waitFor('window.queueWaiting')
    await evaluate(
      `${library}.querySelector('button[aria-label="Close highlight library"]').click()`
    )
    await waitFor(`!${library} && window.queueCanceled`)
    assert.equal(await evaluate('window.playlistCalls'), 0)
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
