import { createRoot } from 'react-dom/client'
import PlayerSettingsModal from '@/features/settings/components/PlayerSettingsModal'
import '@/index.css'

window.savedHotkeys = null

createRoot(document.getElementById('root')).render(
  <main className="mx-auto max-w-3xl p-5">
    <PlayerSettingsModal
      hotkeys={[{ key: 'a', action: 'seek', amount: -1 }]}
      onSave={async (hotkeys) => {
        window.savedHotkeys = hotkeys
      }}
    />
  </main>
)
