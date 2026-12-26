self.addEventListener('push', e => {
  let from = 'A friend';
  try { from = e.data.json().from || from; } catch {}
  e.waitUntil(self.registration.showNotification('Chirkut', {
    body: from + ' wants to chat',
    tag: from,
    icon: '/icon-512.png',
    badge: '/icon-512.png',
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if (c.url.includes('/friends')) return c.focus();
    return clients.openWindow('/friends.html');
  }));
});
