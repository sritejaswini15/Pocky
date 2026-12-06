import { Link } from 'react-router'
import { CREATE_ACTIONS, CreateActionButton } from '../actions'
import { NAV } from '../nav'
import { SectionCard, TINTS } from '../states'

export function QuickActions() {
  return (
    <SectionCard id="quick-actions" title="Quick actions" className="mb-[18px]">
      <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4">
        {CREATE_ACTIONS.map((action) => (
          <li key={action.key}>
            <CreateActionButton action={action} layout="tile" />
          </li>
        ))}
        <li>
          {/* Settlements has its own (placeholder) page already, so this one navigates. */}
          <Link
            to={NAV.settlements.to}
            className="flex h-full flex-col gap-2 rounded-2xl border border-line bg-panel p-3.5 shadow-soft hover:bg-chip/60"
          >
            <span aria-hidden="true" className="grid size-10 place-items-center rounded-full text-xl" style={{ background: TINTS.mint }}>
              🤝
            </span>
            <span className="grid gap-0.5">
              <span className="font-extrabold">View settlements</span>
              <span className="text-[13px] text-mute">Who pays whom to get even</span>
            </span>
          </Link>
        </li>
      </ul>
    </SectionCard>
  )
}
