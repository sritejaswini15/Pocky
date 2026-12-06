import { useId } from 'react'
import { featureName, type FeatureKey } from '../data/features'
import { useCreateGroup } from './groups/CreateGroup'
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
  /** The feature this action still needs. Until it exists the action says so instead of pretending. */
  comingWith?: FeatureKey
}

export const CREATE_ACTIONS: CreateAction[] = [
  { key: 'add-expense', label: 'Add expense', description: 'Log a personal or shared expense', emoji: '🧾', tint: TINTS.peach, comingWith: 'expenses' },
  { key: 'create-group', label: 'Create group', description: 'For a trip, a flat, a dinner club…', emoji: '👯', tint: TINTS.lavender },
  { key: 'scan-bill', label: 'Scan bill', description: 'Snap a receipt to fill in the details', emoji: '📷', tint: TINTS.sky, comingWith: 'bill-scan' },
]

export function comingSoonMessage(action: CreateAction & { comingWith: FeatureKey }): string {
  return `${action.label} arrives with ${featureName(action.comingWith).toLowerCase()} in an upcoming update.`
}

type Layout = 'tile' | 'row'

const actionClass = (layout: Layout) =>
  cx(
    'w-full border border-line text-left transition-colors hover:bg-chip/60',
    layout === 'tile' ? 'flex h-full flex-col gap-2 rounded-2xl bg-panel p-3.5 shadow-soft' : 'flex items-center gap-3 rounded-xl bg-bg p-3',
  )

/**
 * A create action. One that works runs `onDone` (e.g. to close a sheet) and then does its thing.
 * One whose feature isn't built yet is visible, focusable, clearly marked "Coming soon", and explains
 * itself when pressed. It never pretends to work.
 */
export function CreateActionButton({ action, layout, onDone }: { action: CreateAction; layout: Layout; onDone?: () => void }) {
  const toast = useToast()
  const { openCreateGroup } = useCreateGroup()
  const descId = useId()
  const comingWith = action.comingWith

  const run = () => {
    if (comingWith) {
      toast.show(comingSoonMessage({ ...action, comingWith }))
      return
    }
    onDone?.()
    if (action.key === 'create-group') openCreateGroup()
  }

  return (
    <button
      type="button"
      aria-disabled={comingWith ? 'true' : undefined}
      aria-haspopup={comingWith ? undefined : 'dialog'}
      aria-describedby={descId}
      onClick={run}
      className={actionClass(layout)}
    >
      <span
        aria-hidden="true"
        className={cx('grid size-10 shrink-0 place-items-center rounded-full text-xl', comingWith && 'opacity-80')}
        style={{ background: action.tint }}
      >
        {action.emoji}
      </span>
      <span className="grid flex-1 gap-0.5">
        <span className={cx('flex flex-wrap items-center gap-1.5 font-extrabold', comingWith && 'text-ink/70')}>
          {action.label} {comingWith && <ComingSoonBadge />}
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
      description="Start a group now. Adding expenses and scanning bills are on their way."
    >
      <div className="grid gap-2">
        {CREATE_ACTIONS.map((action) => (
          <CreateActionButton key={action.key} action={action} layout="row" onDone={onClose} />
        ))}
      </div>
    </Modal>
  )
}
