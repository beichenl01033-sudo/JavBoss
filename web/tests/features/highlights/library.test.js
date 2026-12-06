import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from '../../helpers/modules.js'
import { createHighlightThumbnailQueue } from '../../../src/features/highlights/thumbnailQueue.js'

test('visual library batches the original scope and isolates failed mark files', async (t) => {
  const [{ loadHighlightBatch }] = await loadModules(t, ['features/highlights/library.js'])
  const query = {
    directoryId: 7,
    subdirectory: 'clips',
    ltxLocal: 'with',
    idolIds: [3],
    seed: 123,
    highlightExclude: true,
  }
  const controller = new AbortController()
  let request
  const result = await loadHighlightBatch({
    snapshot: { query, jav: true },
    offset: 8,
    signal: controller.signal,
    fetcher: async (params) => {
      request = params
      return {
        total: 12,
        items: [
          {
            code: 'TEST-001',
            title: 'Work',
            videos: [
              { id: 1, location_id: 11, highlight_count: 2 },
              { id: 1, location_id: 12, highlight_count: 2 },
              { id: 2, highlight_count: 1 },
              { id: 3, highlight_count: 0 },
            ],
          },
        ],
      }
    },
    fetchMarks: async (id) => {
      if (id === 2) throw new Error('Unreadable mark file')
      return { items: [{ time: 0, label: 'Start' }] }
    },
  })
  assert.deepEqual(request, {
    ...query,
    highlightOnly: true,
    highlightExclude: false,
    offset: 8,
    limit: 8,
    signal: controller.signal,
  })
  assert.equal(query.highlightExclude, true)
  assert.equal(result.total, 12)
  assert.equal(result.nextOffset, 9)
  assert.equal(result.hasMore, true)
  assert.equal(result.groups.length, 2)
  assert.equal(result.groups[0].video.location_id, 11)
  assert.equal(result.groups[0].video.jav.code, 'TEST-001')
  assert.equal(result.groups[0].doc.items[0].time, 0)
  assert.match(result.groups[1].error.message, /Unreadable/)
})

test('visual library cancels stale loads and retains the selected zero-second queue start', async (t) => {
  const [{ loadHighlightBatch, highlightQueueStart }] = await loadModules(t, [
    'features/highlights/library.js',
  ])
  const controller = new AbortController()
  await assert.rejects(
    loadHighlightBatch({
      snapshot: { query: {}, jav: false },
      offset: 0,
      signal: controller.signal,
      fetcher: async () => ({ items: [{ id: 2, highlight_count: 1 }], total: 1 }),
      fetchMarks: async () => {
        controller.abort()
        throw new DOMException('Aborted', 'AbortError')
      },
    }),
    { name: 'AbortError' }
  )
  const videos = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const result = highlightQueueStart(videos, { id: 2 }, 0)
  assert.equal(result.startIndex, 1)
  assert.equal(result.videos[1].highlight_time, 0)
  assert.equal(result.videos[0].highlight_time, undefined)
  assert.equal(videos[1].highlight_time, undefined)
  assert.equal(highlightQueueStart(videos, { id: 99 }, 1), null)
})

test('infinite library advances by catalog rows, merges repeated videos and stops on empty batches', async (t) => {
  const [{ loadHighlightBatch, appendHighlightBatch }] = await loadModules(t, [
    'features/highlights/library.js',
  ])
  const first = {
    groups: [{ video: { id: 1 }, doc: { items: [] } }],
    total: 10,
    nextOffset: 4,
    hasMore: true,
  }
  const batch = await loadHighlightBatch({
    snapshot: { jav: true, query: {} },
    offset: 4,
    fetcher: async () => ({
      items: [
        {
          code: 'A',
          videos: [
            { id: 1, highlight_count: 1 },
            { id: 2, highlight_count: 1 },
          ],
        },
        { code: 'B', videos: [{ id: 3, highlight_count: 1 }] },
      ],
      total: 10,
    }),
    fetchMarks: async () => ({ items: [{ time: 0 }] }),
  })
  const merged = appendHighlightBatch(first, batch)
  assert.equal(merged.nextOffset, 6)
  assert.equal(merged.hasMore, true)
  assert.deepEqual(
    merged.groups.map((group) => group.video.id),
    [1, 2, 3]
  )
  assert.equal(merged.groups[0].doc.items.length, 1)
  assert.equal(first.groups[0].doc.items.length, 0)
  const empty = await loadHighlightBatch({
    snapshot: { jav: false, query: {} },
    offset: merged.nextOffset,
    fetcher: async () => ({ items: [], total: 10 }),
    fetchMarks: () => assert.fail('No marks should be read for an empty batch'),
  })
  assert.equal(empty.nextOffset, 6)
  assert.equal(empty.hasMore, false)
  assert.equal(appendHighlightBatch(merged, empty).groups.length, 3)
})

test('preview requests are bounded to two and canceled waiting cards never read media', async () => {
  const queue = createHighlightThumbnailQueue()
  const releases = []
  const calls = []
  let active = 0
  let peak = 0
  const controllers = Array.from({ length: 4 }, () => new AbortController())
  const results = controllers.map((controller, index) =>
    queue(async () => {
      calls.push(index)
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => releases.push(resolve))
      active -= 1
      return index
    }, controller.signal)
  )
  const canceled = assert.rejects(results[2], { name: 'AbortError' })
  controllers[2].abort()
  await Promise.resolve()
  assert.deepEqual(calls, [0, 1])
  releases.shift()()
  assert.equal(await results[0], 0)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, [0, 1, 3])
  while (releases.length) releases.shift()()
  await Promise.all([results[1], results[3], canceled])
  assert.equal(peak, 2)
})

test('preview failures release slots and an already aborted request does not start', async () => {
  const queue = createHighlightThumbnailQueue(1)
  const controller = new AbortController()
  await assert.rejects(
    queue(() => {
      throw new Error('Offline drive')
    }, controller.signal),
    /Offline/
  )
  assert.equal(await queue(() => 'next', controller.signal), 'next')
  controller.abort()
  await assert.rejects(
    queue(() => assert.fail('must not start'), controller.signal),
    { name: 'AbortError' }
  )
})

test('highlight playback serializes an input-video start index independently from its time', async (t) => {
  const [{ playHighlights }] = await loadModules(t, ['features/highlights/api.js'])
  let body
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    body = JSON.parse(init.body)
    return Response.json({ count: 3 })
  })
  await playHighlights(
    [
      { id: 1, location_id: 5 },
      { id: 2, highlight_time: 0 },
    ],
    { startIndex: 1, previewSeconds: 30, leadSeconds: 3 }
  )
  assert.equal(body.start_index, 1)
  assert.equal(body.items[1].highlight_time, 0)
  assert.equal(body.preview_seconds, 30)
  assert.equal(body.lead_seconds, 3)
})
