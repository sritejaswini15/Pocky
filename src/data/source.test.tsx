import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '../auth/context'
import { createFakeSupabase, makeSession, TEST_CONFIG } from '../../tests/support/fake-supabase'
import { notYet, remote, SourceError, useSource, type Source } from './source'

function withAuth(children: React.ReactNode) {
  const fake = createFakeSupabase()
  const session = makeSession()
  const value = { client: fake.client, config: TEST_CONFIG, user: session.user, session } as unknown as AuthContextValue
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

function Probe({ source }: { source: Source<number> }) {
  const r = useSource(source)
  return (
    <div>
      <span data-testid="status">{r.status}</span>
      {r.status === 'ready' && <span data-testid="data">{r.data}</span>}
      {r.status === 'error' && <span data-testid="error">{r.message}</span>}
      {r.status === 'unavailable' && <span data-testid="feature">{r.feature}</span>}
      <button onClick={r.retry}>retry</button>
      <button onClick={r.refresh}>refresh</button>
    </div>
  )
}

describe('useSource', () => {
  it('reports a not-yet-built feature immediately, without loading or a request', () => {
    render(withAuth(<Probe source={notYet<number>('groups')} />))
    expect(screen.getByTestId('status')).toHaveTextContent('unavailable')
    expect(screen.getByTestId('feature')).toHaveTextContent('groups')
  })

  it('loads a remote source for the signed-in user', async () => {
    const load = vi.fn(async ({ userId }: { userId: string }) => (userId ? 4200 : 0))
    render(withAuth(<Probe source={remote('test.ok', load)} />))
    expect(screen.getByTestId('status')).toHaveTextContent('loading')
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('4200'))
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ userId: makeSession().user.id, signal: expect.any(AbortSignal) }))
  })

  it('shows an error and recovers on retry', async () => {
    const user = userEvent.setup()
    let fail = true
    const source = remote('test.flaky', async () => {
      if (fail) throw new SourceError('Groups are taking a nap.')
      return 7
    })
    render(withAuth(<Probe source={source} />))
    expect(await screen.findByTestId('error')).toHaveTextContent('Groups are taking a nap.')
    fail = false
    await user.click(screen.getByRole('button', { name: 'retry' }))
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('7'))
  })

  it('uses a generic message for unexpected errors and aborts on unmount', async () => {
    let seen: AbortSignal | null = null
    const hanging = remote<number>('test.hang', ({ signal }) => {
      seen = signal
      return new Promise(() => {})
    })
    const { unmount } = render(withAuth(<Probe source={hanging} />))
    await waitFor(() => expect(seen).not.toBeNull())
    unmount()
    expect(seen!.aborted).toBe(true)

    render(withAuth(<Probe source={remote('test.boom', async () => Promise.reject(new Error('internal details')))} />))
    expect(await screen.findByTestId('error')).toHaveTextContent("We couldn't load this right now.")
  })

  it('refresh() reloads in the background, keeping the current data on screen', async () => {
    const user = userEvent.setup()
    let value = 1
    let release: () => void = () => {}
    const source = remote('test.refresh', () => new Promise<number>((resolve) => {
      const v = value
      release = () => resolve(v)
      if (v === 1) release()
    }))
    render(withAuth(<Probe source={source} />))
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('1'))

    value = 2
    await user.click(screen.getByRole('button', { name: 'refresh' }))
    expect(screen.getByTestId('status')).toHaveTextContent('ready')
    expect(screen.getByTestId('data')).toHaveTextContent('1')
    release()
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('2'))

    // retry() still shows the loading state.
    value = 3
    await user.click(screen.getByRole('button', { name: 'retry' }))
    expect(screen.getByTestId('status')).toHaveTextContent('loading')
    release()
    await waitFor(() => expect(screen.getByTestId('data')).toHaveTextContent('3'))
  })
})
