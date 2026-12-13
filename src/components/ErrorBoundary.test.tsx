import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'

let broken = true
function Fragile({ label }: { label: string }) {
  if (broken) throw new Error('render failed')
  return <p>{label} works</p>
}

function Switcher() {
  const [page, setPage] = useState('a')
  return (
    <>
      <button type="button" onClick={() => setPage('b')}>
        Go to b
      </button>
      <ErrorBoundary resetKey={page}>
        <Fragile label={page} />
      </ErrorBoundary>
    </>
  )
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    broken = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows a way out instead of a blank page, and tries the screen again', async () => {
    const user = userEvent.setup()
    render(
      <ErrorBoundary>
        <Fragile label="Screen" />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong on this screen')
    expect(screen.getByRole('button', { name: 'Go to the dashboard' })).toBeInTheDocument()
    broken = false
    await user.click(screen.getByRole('button', { name: /Try again/ }))
    expect(screen.getByText('Screen works')).toBeInTheDocument()
  })

  it('clears when you go to another page', async () => {
    const user = userEvent.setup()
    render(<Switcher />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    broken = false
    await user.click(screen.getByRole('button', { name: 'Go to b' }))
    expect(screen.getByText('b works')).toBeInTheDocument()
  })
})
