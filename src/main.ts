import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// El aviso de instalación puede llegar antes de que cargue el panel: se guarda para InstallAppService.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  (window as unknown as { __nexiaInstallPrompt?: Event }).__nexiaInstallPrompt = event;
});

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err));

// PWA: service worker propio (public/sw.js) solo en producción y nunca en localhost.
if (!isDevMode() && 'serviceWorker' in navigator && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.error('No se pudo registrar el service worker', err));
  });
}
