import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@/app/App'
import { queryClient } from '@/lib/queryClient'
import { keepOfflineCopy, restoreOfflineCopy } from '@/lib/offlineCopy'
import { registerLanguages, setLanguage, storedChoice } from '@/lib/i18n'
import { applyAppearance, currentAppearance, watchSystemTheme } from '@/features/settings/theme'
import '@/styles/app.css'


applyAppearance(currentAppearance())
watchSystemTheme()

// Installable app: register the service worker (production builds only; it never caches /api).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'))
}

// Each language's dictionary is fetched only when that language is used.
registerLanguages({ uk: () => import('@/locales/uk'), ru: () => import('@/locales/ru') })

// "Keep a copy on this device" (opt-in): the last data is back before the first paint, so pages
// open at once; then the cache is saved again as it changes (lib/offlineCopy.ts).
const restored = restoreOfflineCopy(queryClient).catch(() => false).finally(() => keepOfflineCopy(queryClient))

// The language this browser remembers is loaded before the first paint, so nothing flashes in English.
void Promise.all([setLanguage(storedChoice()), restored]).finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App queryClient={queryClient} />
    </StrictMode>,
  )
})
