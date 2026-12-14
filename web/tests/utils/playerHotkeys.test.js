import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModules } from '../helpers/modules.js'

test('player hotkeys accept playback control actions and wheel keys', async (t) => {
  const [hotkeys, { zh }] = await loadModules(t, ['utils/playerHotkeys.js', 'utils/i18n.js'])
  const { PLAYER_HOTKEY_ACTIONS: actions } = hotkeys

  assert.deepEqual(
    hotkeys.normalizePlayerHotkey({ key: 'L', action: actions.TOGGLE_PLAYLIST, amount: 7 }),
    { key: 'l', action: actions.TOGGLE_PLAYLIST, amount: 0 }
  )
  assert.deepEqual(
    hotkeys.normalizePlayerHotkey({ key: 'WheelDown', action: actions.SEEK, amount: '-10' }),
    { key: 'WheelDown', action: actions.SEEK, amount: -10 }
  )
  assert.equal(hotkeys.normalizePlayerHotkey({ key: 'p', action: 'quit', amount: 0 }), null)
  assert.equal(hotkeys.normalizePlayerHotkey({ key: 'p', action: actions.SEEK, amount: 0 }), null)
  assert.equal(hotkeys.playerHotkeyActionNeedsAmount(actions.MUTE), false)
  assert.equal(hotkeys.playerHotkeyActionNeedsAmount(actions.VOLUME), true)

  const defaults = hotkeys.parsePlayerHotkeys('')
  for (const [key, action] of [
    ['PageUp', actions.PLAYLIST_PREV],
    ['PageDown', actions.PLAYLIST_NEXT],
    ['Enter', actions.FULLSCREEN],
    ['m', actions.MUTE],
    ['l', actions.TOGGLE_PLAYLIST],
    ['WheelUp', actions.VOLUME],
    ['WheelDown', actions.VOLUME],
  ]) {
    assert.equal(defaults.find((item) => item.key === key)?.action, action, key)
  }

  const saved = hotkeys.parsePlayerHotkeys(
    JSON.stringify([{ key: 'k', action: actions.LOCATE_CURRENT, amount: 0 }])
  )
  assert.deepEqual(
    saved.map((item) => item.key),
    ['k', 'e']
  )
  assert.equal(hotkeys.formatPlayerHotkeyKey('WheelUp'), zh('滚轮上', 'Wheel up'))
  assert.equal(
    hotkeys.describePlayerHotkey({ key: 'k', action: actions.LOCATE_CURRENT, amount: 0 }),
    zh('K：播放列表回到当前视频', 'K: Reveal current video in playlist')
  )
  assert.equal(
    hotkeys.describePlayerHotkey({ key: 'WheelUp', action: actions.VOLUME, amount: 5 }),
    zh('滚轮上：音量 +5%', 'Wheel up: Volume +5%')
  )
})
