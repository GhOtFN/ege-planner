self.addEventListener('push', function(event) {
  let data = { title: 'ЕГЭ-Планер', body: 'Новое уведомление', url: '/' };
  if (event.data) {
    try {
      const parsed = event.data.json();
      data = {
        title: parsed.title || data.title,
        body: parsed.body || data.body,
        url: parsed.url || '/',
      };
    } catch (e) {
      data.body = event.data.text();
    }
  }
  const options = {
    body: data.body,
    icon: '/plan.png',
    badge: '/plan.png',
    vibrate: [100, 50, 100],
    data: { url: data.url || '/' },
    tag: data.url && data.url.startsWith('/chat') ? 'chat-message' : undefined,
    renotify: true,
  };
  event.waitUntil(self.registration.showNotification(data.title, options));
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const target = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      for (const client of list) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) client.navigate(target).catch(function() {});
          return;
        }
      }
      return clients.openWindow(target);
    })
  );
});
