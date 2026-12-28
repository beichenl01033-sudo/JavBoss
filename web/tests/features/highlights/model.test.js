import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectHighlightVideos,
  formatHighlightViews,
  highlightCount,
  highlightViewsByTime,
} from '../../../src/features/highlights/model.js'

test('highlight queues retain filters and order across pages and deduplicate content locations', async () => {
  const requests = []
  const result = await collectHighlightVideos({
    jav: true,
    query: { directoryId: 7, idolIds: [9], sort: 'random', seed: 42 },
    fetcher: async (query) => {
      requests.push(query)
      return {
        total: 2,
        items: [
          {
            videos:
              query.offset === 0
                ? [
                    { id: 2, location_id: 12, highlight_count: 3 },
                    { id: 2, location_id: 13, highlight_count: 3 },
                  ]
                : [
                    { id: 3, location_id: 14, highlight_count: 1 },
                    { id: 4, highlight_count: 0 },
                  ],
          },
        ],
      }
    },
  })
  assert.deepEqual(
    result.map((item) => [item.id, item.location_id]),
    [
      [2, 12],
      [3, 14],
    ]
  )
  assert.equal(requests.length, 2)
  for (const query of requests) {
    assert.equal(query.directoryId, 7)
    assert.deepEqual(query.idolIds, [9])
    assert.equal(query.highlightOnly, true)
    assert.equal(query.seed, 42)
  }
  assert.equal(
    highlightCount([
      { id: 2, highlight_count: 3 },
      { id: 2, highlight_count: 3 },
    ]),
    3
  )
})

test('closing a queue prevents further page requests', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(
    collectHighlightVideos({
      query: {},
      signal: controller.signal,
      fetcher: async () => {
        calls += 1
        controller.abort()
        return { total: 20, items: [{ id: 1, highlight_count: 2 }] }
      },
    }),
    { name: 'AbortError' }
  )
  assert.equal(calls, 1)
})

test('highlight view labels count views and describe the last one', () => {
  const zh = (_, en) => en
  const now = Date.parse('2026-12-28T12:00:00Z')
  const ago = (ms) => new Date(now - ms).toISOString()
  assert.equal(formatHighlightViews(undefined, zh, now), 'Not viewed yet')
  assert.equal(formatHighlightViews({ count: 0 }, zh, now), 'Not viewed yet')
  assert.equal(
    formatHighlightViews({ count: 1, last_viewed_at: ago(20_000) }, zh, now),
    'Viewed 1× · just now'
  )
  assert.equal(
    formatHighlightViews({ count: 4, last_viewed_at: ago(5 * 60_000) }, zh, now),
    'Viewed 4× · 5 min ago'
  )
  assert.equal(
    formatHighlightViews({ count: 2, last_viewed_at: ago(3 * 3600_000) }, zh, now),
    'Viewed 2× · 3 h ago'
  )
  assert.equal(
    formatHighlightViews({ count: 2, last_viewed_at: ago(2 * 86400_000) }, zh, now),
    'Viewed 2× · 2 d ago'
  )
  assert.equal(
    formatHighlightViews({ count: 9, last_viewed_at: ago(400 * 86400_000) }, zh, now),
    'Viewed 9× · 1 y ago'
  )
  assert.equal(formatHighlightViews({ count: 5, last_viewed_at: 'bad' }, zh, now), 'Viewed 5×')
  const byTime = highlightViewsByTime({ views: [{ time: 12.5, count: 2 }] })
  assert.equal(byTime.get(12.5).count, 2)
  assert.equal(highlightViewsByTime(null).size, 0)
})
