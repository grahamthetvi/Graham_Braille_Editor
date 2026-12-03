import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import i18n from './i18n'
import { isUiLocaleId } from './i18n/locales'
import { loadMonacoMessages } from './i18n/monacoNls'
import './index.css'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'

// The code editor (Monaco) reads its built-in labels once, when it loads, so
// its translations must be in place before App (which imports Monaco) loads.
const startLocale = isUiLocaleId(i18n.language) ? i18n.language : 'en'

void loadMonacoMessages(startLocale)
  .then(() => import('./App.tsx'))
  .then(({ default: App }) => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>,
    )
  })
