import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import { readPublicConfig } from './lib/env'
import { applyThemePreference, readThemePreference } from './lib/theme'
import { createPockyClient } from './lib/supabase'
import { AuthProvider } from './auth/AuthProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastProvider } from './components/Toast'
import { AppRoutes } from './App'
import { SetupRequiredPage } from './pages/StaticPages'

applyThemePreference(readThemePreference())

const root = createRoot(document.getElementById('root')!)
const configResult = readPublicConfig()

if (!configResult.ok) {
  // No backend configured: say so plainly. Pocky never falls back to sample data.
  root.render(
    <StrictMode>
      <SetupRequiredPage problems={configResult.problems} />
    </StrictMode>,
  )
} else {
  const client = createPockyClient(configResult.config)
  root.render(
    <StrictMode>
      <BrowserRouter>
        <ToastProvider>
          <ErrorBoundary fullScreen>
            <AuthProvider client={client} config={configResult.config}>
              <AppRoutes />
            </AuthProvider>
          </ErrorBoundary>
        </ToastProvider>
      </BrowserRouter>
    </StrictMode>,
  )
}
