import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { OtpInput } from './OtpInput'

function Harness({ onComplete }: { onComplete?: (v: string) => void }) {
  const [value, setValue] = useState('')
  return (
    <>
      <OtpInput value={value} onChange={setValue} onComplete={onComplete} autoFocus />
      <output data-testid="value">{value}</output>
    </>
  )
}

const boxes = () => screen.getAllByRole('textbox')

describe('OtpInput', () => {
  it('renders six numeric boxes with SMS autofill on the first', () => {
    render(<Harness />)
    expect(boxes()).toHaveLength(6)
    expect(boxes()[0]).toHaveAttribute('autocomplete', 'one-time-code')
    expect(boxes()[0]).toHaveAttribute('inputmode', 'numeric')
    expect(boxes()[0]).toHaveFocus()
  })

  it('moves to the next box as digits are typed and fires onComplete once', async () => {
    const user = userEvent.setup()
    const onComplete = vi.fn()
    render(<Harness onComplete={onComplete} />)
    await user.keyboard('12')
    expect(boxes()[2]).toHaveFocus()
    await user.keyboard('3456')
    expect(screen.getByTestId('value')).toHaveTextContent('123456')
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(onComplete).toHaveBeenCalledWith('123456')
  })

  it('ignores letters and symbols', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.keyboard('a-1b')
    expect(screen.getByTestId('value')).toHaveTextContent(/^1$/)
  })

  it('Backspace clears and moves back', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.keyboard('123')
    await user.keyboard('{Backspace}')
    expect(screen.getByTestId('value')).toHaveTextContent(/^12$/)
    expect(boxes()[2]).toHaveFocus()
    await user.keyboard('{Backspace}')
    expect(screen.getByTestId('value')).toHaveTextContent(/^1$/)
    expect(boxes()[1]).toHaveFocus()
  })

  it('pasting a full code fills every box', async () => {
    const user = userEvent.setup()
    const onComplete = vi.fn()
    render(<Harness onComplete={onComplete} />)
    await user.paste('Code: 654 321')
    expect(screen.getByTestId('value')).toHaveTextContent('654321')
    expect(onComplete).toHaveBeenCalledWith('654321')
  })

  it('never leaves gaps: clicking an empty later box jumps back to the first empty one', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.keyboard('1')
    await user.click(boxes()[4]!)
    expect(boxes()[1]).toHaveFocus()
  })
})
