/*
 * Notifications push, chargé par le service worker généré (workbox
 * importScripts, voir vite.config.ts). Le contenu (PushPayload, chiffré pour
 * cet appareil) vient de l'API : titre, texte, tag et page à ouvrir.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || 'Canapact';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      tag: data.tag,
      // Même tag : la nouvelle notification remplace l'ancienne, en sonnant.
      renotify: !!data.tag,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      lang: 'fr',
      data: { url: data.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Seulement une page de l'app : jamais une adresse extérieure.
  const target = new URL(
    event.notification.data?.url || '/',
    self.location.origin,
  );
  const url = target.origin === self.location.origin ? target.href : '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ('navigate' in client) await client.navigate(url).catch(() => {});
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
