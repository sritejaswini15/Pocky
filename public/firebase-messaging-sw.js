/*
 * Pocky's push notification service worker (Phase 12).
 *
 * Firebase Cloud Messaging delivers each notification as a data-only web push message
 * (supabase/functions/_shared/push.ts): { id, kind, title, body, link, unread, created_at }. This
 * worker shows it, unless Pocky is open and visible (the app's own list updates live then), and a
 * click opens the screen it's about: an open Pocky tab if there is one, else a new one.
 *
 * It does nothing else: no caching, no requests of its own.
 */

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

function readMessage(event) {
  if (!event.data) return null
  let payload
  try {
    payload = event.data.json()
  } catch {
    return null
  }
  // FCM wraps the message's data as { data: {...} } (older formats put it at the top level).
  const data = payload && typeof payload.data === 'object' && payload.data ? payload.data : payload
  if (!data || typeof data.title !== 'string') return null
  return data
}

function safeLink(link) {
  return typeof link === 'string' && /^\/app(\/[A-Za-z0-9/_?=&.-]*)?$/.test(link) && !link.includes('//') && !link.includes('..')
    ? link
    : '/app/notifications'
}

self.addEventListener('push', (event) => {
  const data = readMessage(event)
  if (!data) return
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const visible = windows.some((w) => w.visibilityState === 'visible' && new URL(w.url).pathname.startsWith('/app'))
      if (visible) return undefined
      if ('setAppBadge' in self.navigator && data.unread) {
        const n = Number(data.unread)
        if (Number.isFinite(n)) self.navigator.setAppBadge(n).catch(() => undefined)
      }
      return self.registration.showNotification(data.title, {
        body: typeof data.body === 'string' ? data.body : '',
        icon: '/icon-192.png',
        badge: '/favicon-32.png',
        tag: typeof data.id === 'string' ? data.id : undefined,
        data: { link: safeLink(data.link), id: data.id },
      })
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const link = safeLink(event.notification.data && event.notification.data.link)
  const id = event.notification.data && typeof event.notification.data.id === 'string' ? event.notification.data.id : null
  // The app marks it read when it opens from here.
  const target = new URL(id ? `${link}${link.includes('?') ? '&' : '?'}notification=${encodeURIComponent(id)}` : link, self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      if (open) return open.focus().then((w) => (w && 'navigate' in w ? w.navigate(target) : undefined))
      return self.clients.openWindow(target)
    }),
  )
})
