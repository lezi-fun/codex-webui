// Local task notifications only: no fetch interception, cache, or push handler.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Focus an existing WebUI tab only. Never navigate to a URL from a notification.
    const page = pages.find(client => {
      const { origin, pathname } = new URL(client.url);
      return origin === self.location.origin && (pathname === '/' || /^\/settings(?:\/|$)/.test(pathname));
    });
    if (page) await page.focus();
  })());
});
