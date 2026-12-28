/**
 * Copies text to the clipboard. Falls back to a hidden textarea where the Clipboard API is
 * missing or denied, as on plain-HTTP LAN deployments. Resolves to whether the copy succeeded.
 */
export async function writeClipboardText(value) {
  if (!value) return false
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      // Fall back for browsers that expose the API but deny it outside a secure context.
    }
  }
  const input = document.createElement('textarea')
  input.value = value
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  const copied = document.execCommand('copy')
  input.remove()
  return copied
}
