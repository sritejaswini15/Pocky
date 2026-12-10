import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { AnswerForm, DecisionBadge, PartBreakdown, VersionLines } from '../components/approvals/ReviewParts'
import { AuthHeading, AuthIntro, AuthScreen, Button, FullScreenLoader, Logo, Notice } from '../components/ui'
import { DECISION_LABELS, fetchSharedExpense, respondToSharedExpense, type SharedExpense } from '../lib/approvals'
import { EXPENSE_CATEGORIES } from '../lib/expenses'
import { GroupActionError } from '../lib/groups'
import { isInviteToken } from '../lib/invites'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'

/** Where a share link's token waits in this tab, out of the address bar. */
const STORAGE_KEY = 'pocky.review-token'

/** Share links' tokens are made like invitation links' (43 characters, base64url). */
function tokenFromHash(hash: string): string | null {
  const value = decodeURIComponent(hash.replace(/^#/, '')).trim()
  return isInviteToken(value) ? value : null
}

function readToken(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function keepToken(token: string) {
  try {
    sessionStorage.setItem(STORAGE_KEY, token)
  } catch {
    // Private mode: it only lasts until the page is reloaded.
  }
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; shared: SharedExpense }

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/**
 * Where an expense's share link lands (/review#<token>), signed out: someone invited by phone who
 * hasn't joined Pocky sees their part of one expense and answers it (Phase 8). The link works for
 * that expense only, until it expires, is replaced, or they join.
 */
export function SharedReviewPage() {
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  usePageTitle('Check an expense')

  const [token] = useState(() => {
    const fromLink = tokenFromHash(location.hash)
    if (fromLink) keepToken(fromLink)
    return fromLink ?? readToken()
  })
  // The token leaves the address bar (and the browser history) straight away.
  useEffect(() => {
    if (location.hash) navigate('/review', { replace: true })
  }, [location.hash, navigate])

  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!token || auth.status === 'loading') return
    let stale = false
    fetchSharedExpense(auth.client, token)
      .then((shared) => !stale && setLoad({ status: 'ready', shared }))
      .catch((err) => !stale && setLoad({ status: 'error', message: err instanceof GroupActionError ? err.message : "We couldn't open this expense. Please try again." }))
    return () => {
      stale = true
    }
  }, [token, auth.client, auth.status, attempt])

  const home = (
    <Button variant="pink" wide onClick={() => navigate(auth.status === 'signedIn' ? '/app' : '/login')}>
      {auth.status === 'signedIn' ? 'Go to your dashboard' : 'Go to Pocky'}
    </Button>
  )

  if (!token) {
    return (
      <AuthScreen labelledBy="review-title">
        <Logo />
        <AuthHeading id="review-title">This link isn't complete</AuthHeading>
        <AuthIntro>Open the link again from the message you received, or ask whoever sent it for a new one.</AuthIntro>
        {home}
      </AuthScreen>
    )
  }
  if (load.status === 'loading') return <FullScreenLoader label="Opening the expense…" />
  if (load.status === 'error') {
    return (
      <AuthScreen labelledBy="review-title">
        <Logo />
        <AuthHeading id="review-title">We couldn't open this expense</AuthHeading>
        <Notice>{load.message}</Notice>
        <Button variant="pink" wide onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </AuthScreen>
    )
  }

  const shared = load.shared
  if (shared.state !== 'ok') {
    const from = shared.state !== 'invalid' && shared.sharedBy ? shared.sharedBy : 'whoever sent it'
    const [title, text] =
      shared.state === 'expired'
        ? ['This link has expired', `Links to check an expense work for 7 days. Ask ${from} for a new one.`]
        : shared.state === 'replaced'
          ? ['This link was replaced', `${from === 'whoever sent it' ? 'A newer link was made' : `${from} made a newer link`} for this expense. Use that one instead.`]
          : shared.state === 'joined'
            ? ['You’re on Pocky now', 'Sign in to see this expense in its group and answer it there.']
            : ['This link isn’t valid', 'It may be mistyped, or no longer in use. Ask whoever sent it for a new one.']
    return (
      <AuthScreen labelledBy="review-title">
        <Logo />
        <AuthHeading id="review-title">{title}</AuthHeading>
        <AuthIntro>{text}</AuthIntro>
        {home}
      </AuthScreen>
    )
  }
  return <SharedExpenseView shared={shared} token={token} auth={auth} onChanged={() => setAttempt((n) => n + 1)} />
}

function SharedExpenseView({
  shared,
  token,
  auth,
  onChanged,
}: {
  shared: Extract<SharedExpense, { state: 'ok' }>
  token: string
  auth: ReturnType<typeof useAuth>
  onChanged: () => void
}) {
  const { version, you } = shared
  const nameOf = useMemo(() => (memberId: string) => (memberId === you.memberId ? 'You' : (shared.people.get(memberId) ?? 'Someone')), [shared.people, you.memberId])
  const [done, setDone] = useState<string | null>(null)
  const expense = version.expense
  const category = EXPENSE_CATEGORIES[expense.category]
  const waiting = version.status === 'pending' || version.status === 'disputed'
  const canAnswer = waiting && !shared.group.archived

  return (
    <main className="mx-auto grid w-full max-w-[720px] gap-[18px] p-4 pb-10" aria-labelledby="review-title">
      <div className="flex items-center justify-between gap-3">
        <Logo />
        <span className="text-[13px] font-bold text-mute">Link works until {when(shared.expiresAt)}</span>
      </div>
      <header>
        <p className="mt-0 mb-1 text-[15px] font-bold text-mute">
          {shared.group.emoji ?? '👯'} {shared.group.name}
        </p>
        <h1 id="review-title" className="text-[clamp(26px,5vw,36px)] text-balance">
          {expense.title}
        </h1>
        <p className="m-0 mt-2 text-sm text-mute">
          Hi {you.name}. {shared.sharedBy ?? 'Someone'} asked you to check your part of this expense. Nothing counts until everyone in it agrees.
        </p>
        <p className="m-0 mt-1 text-sm text-mute">
          <span aria-hidden="true">{category.emoji}</span> {category.label} · {formatLedgerDate(expense.expenseDate)} · {formatPaise(expense.totalPaise)} · Version{' '}
          {version.number}
          {version.proposedByName ? `, from ${version.proposedByName}` : ''}
        </p>
        {version.changeNote && <p className="m-0 mt-1 text-sm">What changed: “{version.changeNote}”</p>}
      </header>

      {done && <Notice tone="success">{done}</Notice>}
      {!waiting && (
        <Notice tone="info">
          {version.status === 'approved' ? 'Everyone agreed: this expense is approved.' : 'This version isn’t waiting for answers any more.'}
        </Notice>
      )}
      {shared.group.archived && <Notice tone="info">The group is archived, so its expenses can't be answered now.</Notice>}

      <section aria-labelledby="review-part" className="rounded-2xl border border-line bg-panel p-4 shadow-soft">
        <h2 id="review-part" className="mb-3 text-[19px]">
          Your part
        </h2>
        <PartBreakdown expense={expense} memberId={you.memberId} nameOf={nameOf} />
      </section>

      <section aria-labelledby="review-bill" className="rounded-2xl border border-line bg-panel p-4 shadow-soft">
        <h2 id="review-bill" className="mb-3 text-[19px]">
          {expense.bill ? 'The bill' : 'How it’s split'}
        </h2>
        <VersionLines expense={expense} nameOf={nameOf} caption={`Version ${version.number} of ${expense.title}`} />
      </section>

      <section aria-labelledby="review-answer" className="rounded-2xl border border-line bg-panel p-4 shadow-soft">
        <h2 id="review-answer" className="mb-1 text-[19px]">
          Your answer
        </h2>
        {shared.response ? (
          <p className="mt-0 mb-3 flex flex-wrap items-center gap-2 text-sm">
            <DecisionBadge state={shared.response.decision} /> You answered on {when(shared.response.at)}
            {shared.response.note ? `: “${shared.response.note}”` : ''}
          </p>
        ) : (
          <p className="mt-0 mb-3 text-sm text-mute">Not answered yet.</p>
        )}
        {canAnswer && (
          <AnswerForm
            totalPaise={expense.totalPaise}
            current={shared.response?.decision ?? null}
            onAnswer={async (answer) => {
              const status = await respondToSharedExpense(auth.client, token, version.number, answer)
              setDone(
                status === 'approved'
                  ? 'Thanks! Everyone agreed, so the expense is approved.'
                  : `Thanks! Your answer (${DECISION_LABELS[answer.decision].toLowerCase()}) was sent to ${shared.createdByName ?? 'whoever added it'}.`,
              )
              onChanged()
            }}
          />
        )}
      </section>

      <p className="m-0 text-center text-[13px] text-mute">
        Pocky records your answer with this link, so whoever added the expense can see it came from you. Join Pocky to see the whole group.
      </p>
    </main>
  )
}
