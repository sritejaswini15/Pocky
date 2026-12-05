import type { ButtonHTMLAttributes, ReactNode } from 'react'

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/* ---------- Button (prototype .btn / .btn.pink / .btn.plain / .btn.danger) ---------- */

type ButtonVariant = 'default' | 'pink' | 'plain' | 'danger'

const buttonBase =
  'inline-flex items-center justify-center gap-2 min-h-11 px-[18px] rounded-xl font-extrabold whitespace-nowrap ' +
  'transition-[transform,opacity] active:scale-[.99] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100'

const buttonVariants: Record<ButtonVariant, string> = {
  default: 'bg-chip border border-line shadow-soft',
  pink: 'bg-pink text-pinkink border border-transparent shadow-soft',
  plain: 'bg-transparent border-0 shadow-none font-bold',
  danger: 'bg-chip border border-line shadow-soft text-badi',
}

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  loading?: boolean
  wide?: boolean
}

export function Button({
  variant = 'default',
  loading = false,
  wide = false,
  className,
  disabled,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(buttonBase, buttonVariants[variant], wide && 'w-full', className)}
    >
      {loading && <Spinner />}
      {children}
    </button>
  )
}

/* ---------- Spinner ---------- */

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx('inline-block size-[18px] shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent', className)}
    />
  )
}

/* ---------- Brand mark (prototype .brand + .logo) ---------- */

export function BrandMark({ className }: { className?: string }) {
  return (
    <div className={cx('inline-flex items-center gap-2.5 text-[21px] font-black', className)}>
      <span className="grid size-9 place-items-center rounded-[10px] bg-pink text-pinkink">
        <svg className="size-[18px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="3" y="5" width="18" height="15" rx="3" />
          <path d="M3 10h18M9 14h6" />
        </svg>
      </span>
      <span>
        pocky <span aria-hidden="true">🪙</span>
      </span>
    </div>
  )
}

/* ---------- Auth screen card (prototype #login + .lc) ---------- */

export function AuthScreen({ children, labelledBy }: { children: ReactNode; labelledBy?: string }) {
  return (
    <main className="grid min-h-full place-items-center overflow-auto p-4" aria-labelledby={labelledBy}>
      <div className="w-full max-w-[380px] animate-pop rounded-[18px] border border-line bg-panel px-6 pt-[26px] pb-[22px] text-center shadow-soft">
        {children}
      </div>
    </main>
  )
}

export function AuthHeading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h1 id={id} className="mt-5 mb-2 text-[clamp(22px,5vw,26px)] text-balance">
      {children}
    </h1>
  )
}

export function AuthIntro({ children }: { children: ReactNode }) {
  return <p className="mt-0 mb-[18px] text-[15px] text-mute">{children}</p>
}

/* ---------- Card (prototype .card) ---------- */

export function Card({ children, className, as: Tag = 'section', ...rest }: { children: ReactNode; className?: string; as?: 'section' | 'div'; 'aria-labelledby'?: string }) {
  return (
    <Tag {...rest} className={cx('rounded-2xl border border-line bg-panel p-4 shadow-soft', className)}>
      {children}
    </Tag>
  )
}

/* ---------- Notice (inline success / error / info) ---------- */

type NoticeTone = 'error' | 'success' | 'info'

const noticeTones: Record<NoticeTone, string> = {
  error: 'bg-bad text-badi',
  success: 'bg-good text-goodi',
  info: 'bg-chip text-ink border border-line',
}

export function Notice({
  tone = 'error',
  children,
  action,
  className,
}: {
  tone?: NoticeTone
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cx('mb-3 flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-left text-sm font-bold', noticeTones[tone], className)}
    >
      <span className="flex-1">{children}</span>
      {action}
    </div>
  )
}

/* ---------- Full-screen loading / problem states ---------- */

export function FullScreenLoader({ label }: { label: string }) {
  return (
    <main className="grid min-h-full place-items-center p-4" aria-busy="true">
      <div role="status" className="flex flex-col items-center gap-3 text-mute">
        <BrandMark className="text-ink" />
        <span className="flex items-center gap-2 font-bold">
          <Spinner />
          {label}
        </span>
      </div>
    </main>
  )
}

/* ---------- Avatar (prototype .av) ---------- */

export function Avatar({
  emoji,
  imageUrl,
  name,
  size = 'md',
}: {
  emoji?: string | null
  imageUrl?: string | null
  name?: string | null
  size?: 'sm' | 'md' | 'lg'
}) {
  const sizes = { sm: 'size-[34px] text-[17px]', md: 'size-10 text-xl', lg: 'size-16 text-[32px]' }
  const base = cx('inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-chip', sizes[size])
  if (emoji) {
    return (
      <span className={base} role="img" aria-label={name ? `${name}'s avatar` : 'Avatar'}>
        {emoji}
      </span>
    )
  }
  if (imageUrl) {
    return <img className={cx(base, 'object-cover')} src={imageUrl} alt={name ? `${name}'s avatar` : 'Avatar'} referrerPolicy="no-referrer" />
  }
  return (
    <span className={cx(base, 'font-black text-mute')} aria-hidden="true">
      {(name?.trim()[0] ?? '🙂').toUpperCase()}
    </span>
  )
}
