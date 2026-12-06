import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon } from './icons'
import { cx } from './ui'

type Variant = 'dialog' | 'sheet' | 'drawer'

const containerClass: Record<Variant, string> = {
  dialog: 'grid place-items-center overflow-auto p-4',
  // Docks to the bottom on phones (thumb reach), centres on larger screens.
  sheet: 'grid items-end justify-items-center overflow-auto p-3 sm:place-items-center sm:p-4',
  drawer: 'flex',
}

const panelClass: Record<Variant, string> = {
  dialog: 'w-full max-w-[420px] rounded-2xl bg-panel p-5 animate-pop-fast',
  sheet: 'w-full max-w-[420px] rounded-2xl bg-panel p-5 animate-pop-fast',
  drawer: 'h-full w-[min(320px,88vw)] overflow-auto bg-side animate-slide-in',
}

/**
 * Accessible overlay (prototype .modal / .mbox, and the prototype's phone drawer).
 * Escape and the backdrop close it; focus moves inside, is kept there, and is restored after.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  variant = 'dialog',
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  variant?: Variant
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const ids = { title: useId(), description: useId() }
  // Read through a ref so a new onClose function each render doesn't re-run the focus effect.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    const box = boxRef.current
    const focusables = () =>
      Array.from(
        box?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      )
    // An element marked data-autofocus (e.g. a form's first field) gets focus first.
    ;(box?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0] ?? box)?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusables()
      if (!items.length) return
      const first = items[0]!
      const last = items[items.length - 1]!
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    const { overflow } = document.body.style
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      previouslyFocused?.focus?.()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className={cx('fixed inset-0 z-50 bg-[rgba(30,20,10,.45)]', containerClass[variant])}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.title}
        aria-describedby={description ? ids.description : undefined}
        tabIndex={-1}
        className={cx('relative shadow-[0_20px_60px_rgba(0,0,0,.25)] outline-none', panelClass[variant])}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-2.5 right-2.5 z-10 grid size-11 place-items-center rounded-xl hover:bg-chip"
        >
          <CloseIcon />
        </button>
        <h2 id={ids.title} className={variant === 'drawer' ? 'sr-only' : 'pr-12 text-xl'}>
          {title}
        </h2>
        {description && (
          <p id={ids.description} className={variant === 'drawer' ? 'sr-only' : 'mt-1 mb-3.5 text-sm text-mute'}>
            {description}
          </p>
        )}
        {children}
      </div>
    </div>,
    document.body,
  )
}
