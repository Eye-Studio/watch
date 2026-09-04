// import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AppDialogProvider } from './components/AppDialogProvider.tsx'
import { LanguageSwitcher, LocaleProvider, TranslationBoundary } from './i18n/LocaleProvider.tsx'
import { installRuntimeFetchBase, withRuntimeBase } from './runtimeBase.ts'

installRuntimeFetchBase()

const syncFaviconToTheme = () => {
  const link = document.getElementById('app-favicon') as HTMLLinkElement | null
  if (!link) return

  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  link.href = withRuntimeBase(prefersDark ? '/logo-light.svg' : '/logo-dark.svg')
}

syncFaviconToTheme()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncFaviconToTheme)

document.documentElement.style.background = '#0b0d10'
document.body.style.background = '#0b0d10'

createRoot(document.getElementById('root')!).render(
  // <StrictMode>
    <LocaleProvider>
      <TranslationBoundary>
        <AppDialogProvider>
          <App />
          <LanguageSwitcher />
        </AppDialogProvider>
      </TranslationBoundary>
    </LocaleProvider>
  // </StrictMode>,
)
