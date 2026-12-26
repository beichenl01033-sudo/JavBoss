import { zh } from '@/utils/i18n'

export const ROTATE_EVENT = 'javbossrotate'

// A control-bar button stays reachable in Video.js fullscreen, unlike the
// window toolbar. React owns the rotation; the button only requests it.
export function registerRotateButton(videojs) {
  const Button = videojs.getComponent('Button')
  class RotateButton extends Button {
    constructor(player, options) {
      super(player, options)
      this.controlText(zh('旋转画面', 'Rotate'))
    }

    buildCSSClass() {
      return `vjs-javboss-rotate ${super.buildCSSClass()}`
    }

    handleClick() {
      this.player().trigger(ROTATE_EVENT)
    }
  }
  videojs.registerComponent('JavBossRotateButton', RotateButton)
}

export function normalizeRotation(degrees) {
  const value = Number(degrees)
  return value === 90 || value === 180 || value === 270 ? value : 0
}
