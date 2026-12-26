self.addEventListener('push', e => {
  const { from } = e.data.json();
  e.waitUntil(self.registration.showNotification('Chirkut', { body: from + ' wants to chat', tag: from }));
});
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(clients.openWindow('/friends.html')); });
