import type { ReactNode } from 'react'

/* Prototype .ovh: muted kicker, big 900-weight title, optional actions on the right. */
export function PageHeader({
  kicker,
  title,
  children,
  actions,
}: {
  kicker?: string
  title: string
  children?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="mb-[18px] flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {kicker && <p className="mt-0 mb-1 text-[15px] font-bold text-mute">{kicker}</p>}
        <h1 className="text-[clamp(28px,4vw,40px)] text-balance">{title}</h1>
        {children}
      </div>
      {actions}
    </header>
  )
}
