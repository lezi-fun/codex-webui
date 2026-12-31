// Permission describes the browser, not the user's saved WebUI preference.
export function taskNotificationPermission() {
  if (window.isSecureContext === false) return 'insecure';
  const api = window.Notification;
  if (typeof api !== 'function') return 'unsupported';
  const permission = api.permission;
  if (permission === 'granted' || permission === 'denied') return permission;
  return permission === 'default' && typeof api.requestPermission === 'function' ? 'default' : 'unsupported';
}

let workerRegistration;
async function registerNotificationWorker() {
  // A narrow scope keeps this worker away from navigation and other app traffic.
  const registration = await navigator.serviceWorker.register('/assets/task-notifications/worker.js');
  if (registration.active) return registration;
  const worker = registration.installing || registration.waiting;
  if (!worker) throw new Error('Notification worker is unavailable');
  // navigator.serviceWorker.ready would wait for a worker controlling the page,
  // which this deliberately isolated registration never does.
  await new Promise((resolve, reject) => {
    const finish = ok => {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', check);
      if (ok) resolve(); else reject(new Error('Notification worker did not activate'));
    };
    const check = () => {
      if (worker.state === 'activated') finish(true);
      else if (worker.state === 'redundant') finish(false);
    };
    const timeout = setTimeout(() => finish(false), 5000);
    worker.addEventListener('statechange', check);
    check();
  });
  return registration;
}

export async function deliverTaskNotification(title, options, canDeliver) {
  if (!canDeliver()) return false;
  try {
    new window.Notification(title, options);
    return true;
  } catch (error) {
    // Mobile browsers can expose Notification and grant permission while
    // rejecting the page constructor. No push subscription is needed.
    if (!navigator.serviceWorker?.register) throw error;
  }
  try {
    workerRegistration ??= registerNotificationWorker();
    const registration = await workerRegistration;
    if (!canDeliver()) return false; // Focus, opt-out or permission may have changed.
    await registration.showNotification(title, options);
    return true;
  } catch (error) {
    workerRegistration = undefined;
    throw error;
  }
}
