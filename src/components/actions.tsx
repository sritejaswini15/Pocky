import { useId } from 'react'
import { featureName, type FeatureKey } from '../data/features'
import { Modal } from './Modal'
import { ComingSoonBadge, TINTS } from './states'
import { useToast } from './Toast'
import { cx } from './ui'

export type CreateAction = {
  key: 'add-expense' | 'create-group' | 'scan-bill'
  label: string
  description: string
  emoji: string
  tint: string
  /** The feature this action needs; until it exists the action says so instead of pretending. */
  feature: FeatureKey
}

export const CREATE_ACTIONS: CreateAction[] = [
  { key: 'add-expense', label: 'Add expense', description: 'Log a personal or shared expense', emoji: '🧾', tint: TINTS.peach, feature: 'expenses' },
  { key: 'create-group', label: 'Create group', description: 'For a trip, a flat, a dinner club…', emoji: '👯', tint: TINTS.lavender, feature: 'groups' },
  { key: 'scan-bill', label: 'Scan bill', description: 'Snap a receipt to fill in the details', emoji: '📷', tint: TINTS.sky, feature: 'bill-scan' },
]

export function comingSoonMessage(action: CreateAction): string {
  return `${action.label} arrives with ${featureName(action.feature).toLowerCase()} in an upcoming update.`
}

/**
 * An action whose feature isn't built yet: visible, focusable, clearly marked "Coming soon",
 * and it explains itself when pressed. It never pretends to work.
 */
export function ComingSoonAction({ action, layout }: { action: CreateAction; layout: 'tile' | 'row' }) {
  const toast = useToast()
  const descId = useId()
  return (
    <button
      type="button"
      aria-disabled="true"
      aria-describedby={descId}
      onClick={() => toast.show(comingSoonMessage(action))}
      className={cx(
        'w-full border border-line text-left transition-colors hover:bg-chip/60',
        layout === 'tile'
          ? 'flex h-full flex-col gap-2 rounded-2xl bg-panel p-3.5 shadow-soft'
          : 'flex items-center gap-3 rounded-xl bg-bg p-3',
      )}
    >
      <span
        aria-hidden="true"
        className="grid size-10 shrink-0 place-items-center rounded-full text-xl opacity-80"
        style={{ background: action.tint }}
      >
        {action.emoji}
      </span>
      <span className="grid flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-1.5 font-extrabold text-ink/70">
          {action.label} <ComingSoonBadge />
        </span>
        <span id={descId} className="text-[13px] text-mute">
          {action.description}
        </span>
      </span>
    </button>
  )
}

/** The prototype's "+" pop menu, as a sheet. Opened by the phone + button and desktop "Add expense". */
export function QuickAddSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      variant="sheet"
      title="Add to Pocky"
      description="Adding expenses, groups and bills is on its way. These will work in an upcoming update."
    >
      <div className="grid gap-2">
        {CREATE_ACTIONS.map((action) => (
          <ComingSoonAction key={action.key} action={action} layout="row" />
        ))}
      </div>
    </Modal>
  )
}
