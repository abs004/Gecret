/**
 * Holds the browser's beforeinstallprompt event from the moment the main entry loads
 * until the inbox is ready to offer the one-tap install button.
 */

let deferredPrompt = null;
const listeners = new Set();

function notify() {
  for (const listener of Array.from(listeners)) listener();
}

export function captureInstallPrompt(event) {
  if (!event) return;
  deferredPrompt = event;
  notify();
}

export function getInstallPrompt() {
  return deferredPrompt;
}

export function consumeInstallPrompt() {
  const event = deferredPrompt;
  if (!event) return null;
  deferredPrompt = null;
  notify();
  return event;
}

export function clearInstallPrompt() {
  if (deferredPrompt === null) return;
  deferredPrompt = null;
  notify();
}

export function subscribeInstallPrompt(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
