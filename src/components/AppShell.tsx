import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { inboxCountsSource, onInboxChanged } from '../data/inbox'
import { notificationsChanged, unreadCountSource, useNotificationsChanged, useNotificationsLive } from '../data/notifications'
import { useSource } from '../data/source'
import { setNotificationsRead } from '../lib/notifications'
import { refreshPushToken } from '../lib/push'
import { formatPhoneForDisplay } from '../lib/phone'
import type { Profile } from '../lib/profile'
import { QuickAddSheet } from './actions'
import { ErrorBoundary } from './ErrorBoundary'
import { CreateGroupProvider } from './groups/CreateGroup'
import { BellIcon, InboxIcon, MenuIcon, PlusIcon } from './icons'
import { Modal } from './Modal'
import { BOTTOM_NAV_LEFT, BOTTOM_NAV_RIGHT, NAV, SIDEBAR_NAV, type NavItem } from './nav'
import { Skeleton } from './states'
import { Avatar, Button, cx, Logo } from './ui'

/* ------------------------------------------------------------------------------------------------
 * Authenticated layout.
 *   ≥ lg : left sidebar (brand, inbox button, Add expense, navigation, profile) + main content.
 *   < lg : top bar (menu → drawer with the same sidebar, inbox) + bottom navigation with a
 *          central Add button.
 * All navigation is client-side, so the session is never interrupted.
 * ---------------------------------------------------------------------------------------------- */

export function AppShell() {
  const { profile } = useAuth()
  const location = useLocation()
  useNotificationsLive()
  useOpenedFromPush()
  usePushTokenRefresh()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const mainRef = useRef<HTMLElement>(null)
  const firstRender = useRef(true)

  // Close the drawer and move focus to the new page's content after client-side navigation.
  useEffect(() => {
    setDrawerOpen(false)
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    mainRef.current?.focus({ preventScroll: true })
    window.scrollTo?.({ top: 0 })
  }, [location.pathname])

  if (profile.status !== 'ready') return null
  const me = profile.profile

  return (
    <CreateGroupProvider>
      <div className="min-h-full lg:grid lg:grid-cols-[272px_minmax(0,1fr)]">
        <a
          href="#main-content"
          className="sr-only z-[70] rounded-xl bg-ink px-4 py-2 font-bold text-bg focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>

        {/* Desktop sidebar */}
        <aside className="sticky top-0 hidden h-dvh border-r border-line bg-side lg:block" aria-label="Sidebar">
          <SidebarContent profile={me} onQuickAdd={() => setQuickAddOpen(true)} />
        </aside>

        <div className="min-w-0">
          {/* Phone top bar */}
          <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-line bg-side/95 px-3 py-2 backdrop-blur lg:hidden">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open menu"
              aria-haspopup="dialog"
              className="grid size-11 place-items-center rounded-xl border border-line bg-chip"
            >
              <MenuIcon />
            </button>
            <Link to={NAV.dashboard.to} aria-label="Pocky dashboard">
              <Logo height={26} />
            </Link>
            <div className="flex items-center">
              <InboxButton />
              <NotificationsButton />
            </div>
          </header>

          <main
            id="main-content"
            ref={mainRef}
            tabIndex={-1}
            className="mx-auto w-full max-w-[1120px] px-4 pt-5 pb-32 outline-none sm:px-6 lg:px-8 lg:pt-7 lg:pb-12"
          >
            <ErrorBoundary resetKey={location.pathname}>
              <Outlet />
            </ErrorBoundary>
          </main>
        </div>

        <BottomNav onQuickAdd={() => setQuickAddOpen(true)} />

        <Modal open={drawerOpen} onClose={() => setDrawerOpen(false)} variant="drawer" title="Menu">
          <SidebarContent
            profile={me}
            inDrawer
            onNavigate={() => setDrawerOpen(false)}
            onQuickAdd={() => {
              setDrawerOpen(false)
              setQuickAddOpen(true)
            }}
          />
        </Modal>

        <QuickAddSheet open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      </div>
    </CreateGroupProvider>
  )
}

/* ---------- Sidebar (desktop aside and phone drawer) ---------- */

function SidebarContent({
  profile,
  onQuickAdd,
  onNavigate,
  inDrawer,
}: {
  profile: Profile
  onQuickAdd: () => void
  /** Called when a link is chosen (closes the drawer even if it's the current page). */
  onNavigate?: () => void
  inDrawer?: boolean
}) {
  return (
    <div className="flex h-full flex-col">
      <div className={cx('flex items-center justify-between gap-2 border-b border-line p-3', inDrawer && 'pr-14')}>
        <Link to={NAV.dashboard.to} aria-label="Pocky dashboard" className="rounded-xl" onClick={onNavigate}>
          <Logo />
        </Link>
        {!inDrawer && (
          <div className="flex items-center">
            <InboxButton />
            <NotificationsButton />
          </div>
        )}
      </div>

      <div className="p-3">
        <Button variant="pink" wide onClick={onQuickAdd} aria-haspopup="dialog">
          <PlusIcon /> Add expense
        </Button>
      </div>

      <nav aria-label="Main" className="flex-1 overflow-auto px-3 pb-3">
        <ul className="m-0 grid list-none gap-1 p-0">
          {SIDEBAR_NAV.map((item) => (
            <li key={item.to}>
              <SidebarLink item={item} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
      </nav>

      <div className="grid gap-1 border-t border-line p-3">
        <SidebarLink item={NAV.settings} onNavigate={onNavigate} />
        <NavLink
          to={NAV.profile.to}
          onClick={onNavigate}
          className={({ isActive }) =>
            cx(
              'flex items-center gap-3 rounded-xl border p-2 text-left',
              isActive ? 'border-line bg-chip shadow-soft' : 'border-transparent hover:bg-chip',
            )
          }
        >
          <Avatar emoji={profile.avatar_emoji} imageUrl={profile.avatar_url} name={profile.full_name} size="sm" />
          <span className="grid min-w-0">
            <b className="truncate font-extrabold">{profile.full_name}</b>
            <small className="truncate text-[13px] text-mute">
              {profile.phone_number ? formatPhoneForDisplay(profile.phone_number) : profile.email ?? 'Your profile'}
            </small>
          </span>
        </NavLink>
      </div>
    </div>
  )
}

/* Prototype .navb / .navb.on */
function SidebarLink({ item, onNavigate }: { item: NavItem; onNavigate?: () => void }) {
  const Icon = item.icon
  return (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onNavigate}
      className={({ isActive }) =>
        cx(
          'flex min-h-11 items-center gap-2.5 rounded-xl border px-3.5 font-extrabold',
          isActive ? 'border-line bg-chip shadow-soft' : 'border-transparent text-ink/80 hover:bg-chip',
        )
      }
    >
      <Icon />
      {item.label}
    </NavLink>
  )
}

/* ---------- Inbox ---------- */

function InboxButton() {
  // How many transactions are waiting to be classified: fetched again on every page and whenever
  // the inbox changes, so the count is never stale.
  const counts = useSource(inboxCountsSource)
  const { refresh } = counts
  const location = useLocation()
  const seen = useRef(location.pathname)
  useEffect(() => {
    if (seen.current === location.pathname) return
    seen.current = location.pathname
    refresh()
  }, [location.pathname, refresh])
  useEffect(() => onInboxChanged(refresh), [refresh])
  const count = counts.status === 'ready' ? counts.data.open : 0
  return (
    <NavLink
      to={NAV.inbox.to}
      aria-label={
        counts.status !== 'ready' ? 'Transactions to classify' : count > 0 ? `${count} ${count === 1 ? 'transaction' : 'transactions'} to classify` : 'No transactions to classify'
      }
      className={({ isActive }) =>
        cx('relative grid size-11 place-items-center rounded-xl', isActive ? 'bg-chip' : 'hover:bg-chip')
      }
    >
      <InboxIcon className="size-5" />
      {count > 0 && (
        <span className="absolute top-1.5 right-1.5 grid min-w-[18px] place-items-center rounded-full bg-bar px-1 text-[11px] font-black text-pinkink">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </NavLink>
  )
}

/* ---------- Notifications ---------- */

function NotificationsButton() {
  // How many are unread: fetched again on every page, and whenever a notification arrives (live)
  // or is read.
  const unread = useSource(unreadCountSource)
  const { refresh } = unread
  const location = useLocation()
  const seen = useRef(location.pathname)
  useEffect(() => {
    if (seen.current === location.pathname) return
    seen.current = location.pathname
    refresh()
  }, [location.pathname, refresh])
  useNotificationsChanged(refresh)
  const count = unread.status === 'ready' ? unread.data : 0
  return (
    <NavLink
      to={NAV.notifications.to}
      aria-label={unread.status !== 'ready' ? 'Notifications' : count > 0 ? `Notifications, ${count} unread` : 'Notifications, none unread'}
      className={({ isActive }) => cx('relative grid size-11 place-items-center rounded-xl', isActive ? 'bg-chip' : 'hover:bg-chip')}
    >
      <BellIcon className="size-5" />
      {count > 0 && (
        <span className="absolute top-1.5 right-1.5 grid min-w-[18px] place-items-center rounded-full bg-pink px-1 text-[11px] font-black text-pinkink">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </NavLink>
  )
}

/* A push notification opens its screen with ?notification=<id>: that one is read now. */
function useOpenedFromPush() {
  const { client } = useAuth()
  const [params, setParams] = useSearchParams()
  const id = params.get('notification')
  useEffect(() => {
    if (!id) return
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('notification')
        return next
      },
      { replace: true },
    )
    if (!/^[0-9a-f-]{36}$/i.test(id)) return
    setNotificationsRead(client, [id], true)
      .then(() => notificationsChanged())
      .catch(() => undefined)
  }, [id, client, setParams])
}

/* Where push is on, the browser's current token is saved again once per start. */
function usePushTokenRefresh() {
  const { client, config } = useAuth()
  useEffect(() => {
    void refreshPushToken(client, config.firebase)
  }, [client, config.firebase])
}

/* ---------- Phone bottom navigation ---------- */

function BottomNav({ onQuickAdd }: { onQuickAdd: () => void }) {
  return (
    <nav
      aria-label="Bottom"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      <ul className="m-0 mx-auto grid max-w-lg list-none grid-cols-5 items-end p-0 px-1">
        {BOTTOM_NAV_LEFT.map((item) => (
          <li key={item.to}>
            <BottomLink item={item} />
          </li>
        ))}
        <li className="flex justify-center">
          <button
            type="button"
            onClick={onQuickAdd}
            aria-label="Add"
            aria-haspopup="dialog"
            className="mb-2 grid size-14 -translate-y-3 place-items-center rounded-full border-4 border-bg bg-pink text-pinkink shadow-soft"
          >
            <PlusIcon className="size-6" />
          </button>
        </li>
        {BOTTOM_NAV_RIGHT.map((item) => (
          <li key={item.to}>
            <BottomLink item={item} />
          </li>
        ))}
      </ul>
    </nav>
  )
}

function BottomLink({ item }: { item: NavItem }) {
  const Icon = item.icon
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={({ isActive }) =>
        cx(
          'flex min-h-14 flex-col items-center justify-center gap-0.5 text-[12px] font-extrabold',
          isActive ? 'text-ink' : 'text-mute',
        )
      }
    >
      {({ isActive }) => (
        <>
          <span className={cx('grid h-7 w-12 place-items-center rounded-full', isActive && 'bg-pink text-pinkink')}>
            <Icon className="size-5" />
          </span>
          {item.label}
        </>
      )}
    </NavLink>
  )
}

/* ---------- Loading skeleton of the whole shell (while the session/profile load) ---------- */

export function AppShellSkeleton() {
  return (
    <div className="min-h-full lg:grid lg:grid-cols-[272px_minmax(0,1fr)]" aria-busy="true">
      <span role="status" className="sr-only">
        Loading Pocky…
      </span>
      <div className="sticky top-0 hidden h-dvh border-r border-line bg-side p-3 lg:block">
        <Logo />
        <Skeleton className="mt-6 h-11 rounded-xl" />
        <div className="mt-4 grid gap-2">
          {Array.from({ length: 7 }, (_, i) => (
            <Skeleton key={i} className="h-10 rounded-xl" />
          ))}
        </div>
      </div>
      <div className="min-w-0">
        <div className="flex items-center justify-between border-b border-line bg-side px-3 py-2 lg:hidden">
          <Skeleton className="size-11 rounded-xl" />
          <Logo height={26} />
          <Skeleton className="size-11 rounded-xl" />
        </div>
        <div className="mx-auto w-full max-w-[1120px] px-4 pt-5 sm:px-6 lg:px-8 lg:pt-7">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-3 h-10 w-64 max-w-full" />
          <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-[104px] rounded-2xl" />
            ))}
          </div>
          <Skeleton className="mt-5 h-48 rounded-2xl" />
        </div>
      </div>
    </div>
  )
}
