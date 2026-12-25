import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './style.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Offline app shell for the scorecard (production build only).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
<<<<<<< HEAD
    const hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Reload once when a new worker takes over, so a stale shell never sticks.
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => registration.update().catch(() => {}))
      .catch(() => { /* PWA support is optional */ });
=======
    navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA support is optional */ });
>>>>>>> ea34304d5e1c06960e641133cc5ef4ebf65c292e
  });
}
