/**
 * #60: installable technician app.
 *
 * Registers the service worker (production builds only: in `npm run dev` it
 * would fight Vite's hot reload) and keeps Chrome's install prompt so the
 * "Install app" button on My Jobs can show it later.
 */
let deferredPrompt = null;
const listeners = new Set();

const notify = () => listeners.forEach((listener) => listener());

export function registerPwa() {
  if (typeof window === 'undefined') return;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });

  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // No service worker (e.g. plain http on a LAN address): the app still works.
      });
    });
  }
}

export const canPromptInstall = () => deferredPrompt !== null;

export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

export const isIos = () =>
  /iphone|ipad|ipod/i.test(window.navigator.userAgent) ||
  (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);

export async function promptInstall() {
  if (!deferredPrompt) return false;
  const prompt = deferredPrompt;
  deferredPrompt = null;
  notify();
  prompt.prompt();
  const { outcome } = await prompt.userChoice;
  return outcome === 'accepted';
}

export function onInstallAvailabilityChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
