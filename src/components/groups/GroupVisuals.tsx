import { GROUP_THEMES, type GroupRole, type GroupStatus, type GroupTheme, type MemberStatus } from '../../lib/groups'
import { cx } from '../ui'

/* Prototype .ge: a group's emoji on its pastel tint. */
const badgeSizes = {
  sm: 'size-11 text-[22px]',
  md: 'size-14 text-[28px]',
  lg: 'size-20 text-[40px]',
} as const

export function GroupBadge({
  emoji,
  theme,
  size = 'sm',
  ring = false,
  className,
}: {
  emoji: string
  theme: GroupTheme
  size?: keyof typeof badgeSizes
  /** A panel-coloured ring, for badges that overlap a cover band. */
  ring?: boolean
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cx('grid shrink-0 place-items-center rounded-full', badgeSizes[size], ring && 'border-4 border-panel', className)}
      style={{ background: GROUP_THEMES[theme].tint }}
    >
      {emoji}
    </span>
  )
}

export function GroupStatusBadge({ status, className }: { status: GroupStatus; className?: string }) {
  return status === 'archived' ? (
    <span className={cx('inline-block rounded-lg bg-chip px-2 py-px text-[12px] font-extrabold whitespace-nowrap text-mute', className)}>
      Archived
    </span>
  ) : (
    <span className={cx('inline-block rounded-lg bg-good px-2 py-px text-[12px] font-extrabold whitespace-nowrap text-goodi', className)}>
      Active
    </span>
  )
}

export function GroupRoleBadge({ role, className }: { role: GroupRole; className?: string }) {
  if (role !== 'admin') return null
  return (
    <span className={cx('inline-block rounded-lg bg-pink px-2 py-px text-[12px] font-extrabold whitespace-nowrap text-pinkink', className)}>
      Admin
    </span>
  )
}

const MEMBER_STATUS_LABEL: Record<Exclude<MemberStatus, 'active'>, string> = {
  pending: 'Invited',
  left: 'Left',
  removed: 'Removed',
}

/** "Invited", "Left" or "Removed"; nothing for current members. */
export function MemberStatusBadge({ status, className }: { status: MemberStatus; className?: string }) {
  if (status === 'active') return null
  return (
    <span
      className={cx(
        'inline-block rounded-lg px-2 py-px text-[12px] font-extrabold whitespace-nowrap',
        status === 'pending' ? 'border border-dashed border-mute/60 text-ink' : 'bg-chip text-mute',
        className,
      )}
    >
      {MEMBER_STATUS_LABEL[status]}
    </span>
  )
}

/** Up to `max` member avatars, overlapping, with "+N" for the rest. Decorative: say the count in text. */
export function AvatarStack({
  people,
  max = 5,
  className,
}: {
  people: { key: string; emoji: string | null; imageUrl: string | null; name: string | null }[]
  max?: number
  className?: string
}) {
  const shown = people.slice(0, max)
  const rest = people.length - shown.length
  return (
    <span aria-hidden="true" className={cx('flex items-center', className)}>
      {shown.map((p) => (
        <span key={p.key} className="-ml-2 inline-grid size-9 place-items-center overflow-hidden rounded-full border-2 border-panel bg-chip text-lg first:ml-0">
          {p.emoji ? (
            p.emoji
          ) : p.imageUrl ? (
            <img src={p.imageUrl} alt="" className="size-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            <span className="text-sm font-black text-mute">{(p.name?.trim()[0] ?? '•').toUpperCase()}</span>
          )}
        </span>
      ))}
      {rest > 0 && (
        <span className="-ml-2 inline-grid size-9 place-items-center rounded-full border-2 border-panel bg-chip text-[12px] font-black text-mute">
          +{rest}
        </span>
      )}
    </span>
  )
}
