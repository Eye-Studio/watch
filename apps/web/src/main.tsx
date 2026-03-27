// import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App.tsx'
import { AppDialogProvider } from './components/AppDialogProvider.tsx'

const syncFaviconToTheme = () => {
  const link = document.getElementById('app-favicon') as HTMLLinkElement | null
  if (!link) return

  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  link.href = prefersDark ? '/logo-light.svg' : '/logo-dark.svg'
}

syncFaviconToTheme()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncFaviconToTheme)

document.documentElement.style.background = '#0b0d10'
document.body.style.background = '#0b0d10'

if (import.meta.env.PROD) {
  registerSW({
    immediate: true,
  })
}

createRoot(document.getElementById('root')!).render(
  // <StrictMode>
    <AppDialogProvider>
      <App />
    </AppDialogProvider>
  // </StrictMode>,
)
