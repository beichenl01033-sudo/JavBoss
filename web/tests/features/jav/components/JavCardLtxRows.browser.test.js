import assert from 'node:assert/strict'
import test from 'node:test'
import { browserUnavailable, openBrowser } from '../../../helpers/browser.js'

const idol = (id, name) => ({ id, name })
const items = [
  {
    id: 1,
    code: 'SSIS-915',
    title: '巨乳上司と童貞部下が出張先の相部屋ホテルで朝まで',
    duration_min: 120,
    studio: { id: 1, name: 'エスワン ナンバーワンスタイル' },
    series: { id: 1, name: '美人上司と部下が出張先の相部屋ホテルで' },
    idols: [idol(1, '彩月七緒')],
    tags: [
      { id: 1, name: '巨乳' },
      { id: 2, name: '单体作品' },
    ],
  },
  {
    id: 2,
    code: 'NMSL-028',
    title: 'ドレイ妻の絶望',
    duration_min: 150,
    studio: { id: 2, name: 'MARLO' },
    idols: [idol(2, '森沢かな（飯岡かなこ）とても長い名前のテスト用の女優')],
    tags: [],
  },
  { id: 3, code: 'DLDSS-604', title: '地元で美容室を開店した人妻', idols: [], tags: [] },
  {
    id: 4,
    code: 'SVVRT-066',
    title: '素人バラエティ素人カップルが挑戦する電圧チンチン',
    duration_min: 200,
    studio: { id: 3, name: 'SOD' },
    series: { id: 2, name: '素人参加バラエティー' },
    idols: ['九井スナオ', '芦名穗花', '小那海あや', '有村のぞみ', '七海'].map((name, i) =>
      idol(10 + i, name)
    ),
    tags: ['企画', '素人', 'バラエティ', '電マ', '中出し', 'ハメ撮り'].map((name, i) => ({
      id: 10 + i,
      name,
    })),
  },
]

test(
  'LTX JAV cards keep each field on a fixed row so cards line up',
  { skip: browserUnavailable, timeout: 60000 },
  async (t) => {
    const { origin, command, evaluate, waitFor } = await openBrowser(t)
    await command('Page.enable')
    await command('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('javboss.ui-style', 'ltx'); window.fixtureJavItems = ${JSON.stringify(items)}`,
    })
    await command('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await command('Page.navigate', { url: `${origin}/tests/fixtures/app.html?view=jav` })
    await waitFor(`document.querySelectorAll('.jav-card').length === 4`)

    // Offsets of each field from its card's top, for the four cards in the first grid row.
    const offsets = () =>
      evaluate(`JSON.stringify([...document.querySelectorAll('.jav-card')].map(card => {
        const top = card.getBoundingClientRect().top
        const at = (selector) => Math.round(card.querySelector(selector).getBoundingClientRect().top - top)
        return {
          row: Math.round(top),
          idols: at('.jav-card__ltx-row--idols'),
          meta: at('.jav-card__ltx-row--meta'),
          series: at('.jav-card__ltx-row--series'),
          tags: at('.jav-card__ltx-row--tags'),
          height: Math.round(card.getBoundingClientRect().height),
        }
      }))`).then(JSON.parse)
    const cards = await offsets()
    assert.equal(new Set(cards.map((card) => card.row)).size, 1, 'cards share one grid row')
    for (const field of ['idols', 'meta', 'series', 'tags', 'height']) {
      assert.equal(
        new Set(cards.map((card) => card[field])).size,
        1,
        `${field} differs: ${JSON.stringify(cards.map((card) => card[field]))}`
      )
    }

    // Every field stays on one line: chips are cut, extra ones fold into a count toggle.
    const fourth = `document.querySelectorAll('.jav-card')[3]`
    assert.ok(
      await evaluate(`Boolean(${fourth}.querySelector('.jav-card__ltx-row--idols button'))`)
    )
    assert.ok(await evaluate(`Boolean(${fourth}.querySelector('.jav-card__ltx-row--tags button'))`))
    const longIdol = await evaluate(`(() => {
      const chip = document.querySelectorAll('.jav-card')[1].querySelector('.jav-idol-chip')
      return chip.scrollWidth > chip.clientWidth && chip.getBoundingClientRect().height <= 20
    })()`)
    assert.equal(longIdol, true)

    // Expanding the idols grows that row instead of hiding the extra names.
    await evaluate(`${fourth}.querySelector('.jav-card__ltx-row--idols button').click()`)
    await waitFor(
      `${fourth}.querySelectorAll('.jav-card__ltx-row--idols .jav-idol-chip').length === 5`
    )
    assert.ok(
      await evaluate(
        `${fourth}.querySelector('.jav-card__ltx-row--idols').getBoundingClientRect().height > 20`
      )
    )
    assert.deepEqual(await evaluate('window.appErrors'), [])
  }
)
