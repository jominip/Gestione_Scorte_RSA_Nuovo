const UPDATE_CHECK_INTERVAL_MS = 60000;

let swInitialized = false;
let refreshing = false;
let updatePending = false;
let wasBackgrounded = false;
let lastUpdateCheck = 0;
let activeRegistration: ServiceWorkerRegistration | null = null;

function triggerReload() {
  if (refreshing || !navigator.onLine) return;
  refreshing = true;
  window.location.reload();
}

function checkForUpdate() {
  if (!activeRegistration || !navigator.onLine) return;
  const now = Date.now();
  if (now - lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS) return;
  lastUpdateCheck = now;
  activeRegistration.update().catch(() => {
    // Rete momentaneamente non disponibile: nessun errore bloccante
  });
}

export function registerServiceWorker() {
  if (swInitialized || !('serviceWorker' in navigator)) return;
  swInitialized = true;

  let hadController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (refreshing) return;

    updatePending = true;
    if (document.visibilityState === 'hidden') {
      wasBackgrounded = true;
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (updatePending) {
        wasBackgrounded = true;
      }
      return;
    }

    if (updatePending && wasBackgrounded && navigator.onLine) {
      triggerReload();
      return;
    }

    checkForUpdate();
  });

  window.addEventListener('online', () => {
    checkForUpdate();
  });

  const startRegistration = () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        activeRegistration = registration;
        checkForUpdate();
      })
      .catch((err) => {
        console.warn('Registrazione Service Worker fallita:', err);
      });
  };

  if (document.readyState === 'complete') {
    startRegistration();
  } else {
    window.addEventListener('load', startRegistration, { once: true });
  }
}