import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { loadConfig, siteOf } from './config';
import { ErrorBoundary } from './ErrorBoundary';
import './i18n';
import './index.css';
import { startTheme } from './lib/theme';

// Light or dark before the first render, so the page never flashes the other mode (D136).
startTheme();
// The control panel has its own look (D155); the customer and pro app keep theirs.
document.documentElement.dataset.site = siteOf(import.meta.env);

// Validates inside the error boundary, so bad configuration shows the recovery page, not a blank one.
function ConfiguredApp() {
  return <App config={loadConfig(import.meta.env)} />;
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root not found');
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <ConfiguredApp />
    </ErrorBoundary>
  </StrictMode>,
);
