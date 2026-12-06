import { useId, useMemo } from 'react'
import { useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { GroupCard, GroupCardSkeleton } from '../components/groups/GroupCard'
import { useCreateGroup } from '../components/groups/CreateGroup'
import { PlusIcon, SearchIcon } from '../components/icons'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionError } from '../components/states'
import { Button, Card, cx } from '../components/ui'
import { myGroupsSource } from '../data/groups'
import { useSource } from '../data/source'
import { filterGroups, type GroupSort, type GroupStatusFilter } from '../lib/groups'
import { usePageTitle } from '../lib/usePageTitle'

const STATUS_FILTERS: { value: GroupStatusFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' },
]

const SORTS: { value: GroupSort; label: string }[] = [
  { value: 'recent', label: 'Recent activity' },
  { value: 'name', label: 'Name (A–Z)' },
]

/** Search, filter and sort live in the URL (?q=…&status=…&sort=…), so Back and reloads keep them. */
function useListParams() {
  const [params, setParams] = useSearchParams()
  const status = (STATUS_FILTERS.find((f) => f.value === params.get('status'))?.value ?? 'active') as GroupStatusFilter
  const sort = (SORTS.find((s) => s.value === params.get('sort'))?.value ?? 'recent') as GroupSort
  const query = params.get('q') ?? ''

  const update = (patch: Partial<{ q: string; status: GroupStatusFilter; sort: GroupSort }>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        const set = (key: string, value: string | undefined, fallback: string) => {
          if (value === undefined) return
          if (value === fallback) next.delete(key)
          else next.set(key, value)
        }
        set('q', patch.q, '')
        set('status', patch.status, 'active')
        set('sort', patch.sort, 'recent')
        return next
      },
      { replace: true },
    )
  }
  return { status, sort, query, update }
}

export function GroupsPage() {
  usePageTitle('Groups')
  const { user } = useAuth()
  const groups = useSource(myGroupsSource)
  const { openCreateGroup } = useCreateGroup()
  const { status, sort, query, update } = useListParams()
  const ids = { search: useId(), sort: useId() }

  const all = groups.status === 'ready' ? groups.data : []
  const visible = useMemo(() => filterGroups(all, { query, status, sort }), [all, query, status, sort])
  const counts = {
    active: all.filter((g) => g.status === 'active').length,
    archived: all.filter((g) => g.status === 'archived').length,
    all: all.length,
  }

  const createButton = (
    <Button variant="pink" onClick={openCreateGroup} aria-haspopup="dialog" className="mt-1">
      <PlusIcon /> New group
    </Button>
  )

  return (
    <>
      <PageHeader kicker="Spend together" title="Groups" actions={createButton} />

      {groups.status === 'error' && <SectionError message={groups.message} onRetry={groups.retry} />}

      {groups.status === 'ready' && all.length === 0 && (
        <Card>
          <EmptyState
            emoji="👯"
            title="No groups yet"
            action={
              <Button variant="pink" onClick={openCreateGroup} aria-haspopup="dialog">
                <PlusIcon /> Create your first group
              </Button>
            }
          >
            Make one for each crew you share costs with: College Friends, Roommates, Goa Trip, Family, the office…
          </EmptyState>
        </Card>
      )}

      {(groups.status === 'loading' || (groups.status === 'ready' && all.length > 0)) && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2.5">
            <label htmlFor={ids.search} className="flex min-h-11 min-w-[min(100%,240px)] flex-1 items-center gap-2 rounded-xl border border-line bg-panel px-3 text-mute focus-within:border-bar focus-within:ring-2 focus-within:ring-bar/40">
              <SearchIcon />
              <span className="sr-only">Search groups</span>
              <input
                id={ids.search}
                type="search"
                value={query}
                onChange={(e) => update({ q: e.target.value })}
                placeholder="Search groups"
                autoComplete="off"
                disabled={groups.status !== 'ready'}
                className="min-h-11 flex-1 border-0 bg-transparent text-base text-ink outline-none"
              />
            </label>

            <div role="group" aria-label="Show groups" className="flex gap-1 rounded-xl border border-line bg-chip p-1">
              {STATUS_FILTERS.map((f) => {
                const pressed = status === f.value
                return (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={pressed}
                    disabled={groups.status !== 'ready'}
                    onClick={() => update({ status: f.value })}
                    className={cx(
                      'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-extrabold',
                      pressed ? 'bg-panel shadow-soft' : 'text-mute hover:text-ink',
                    )}
                  >
                    {f.label}
                    {groups.status === 'ready' && <span className="text-[12px] font-bold text-mute">{counts[f.value]}</span>}
                  </button>
                )
              })}
            </div>

            <label htmlFor={ids.sort} className="sr-only">
              Sort groups by
            </label>
            <select
              id={ids.sort}
              value={sort}
              onChange={(e) => update({ sort: e.target.value as GroupSort })}
              disabled={groups.status !== 'ready'}
              className="min-h-11 rounded-xl border border-line bg-panel px-3 text-sm font-extrabold outline-none focus:border-bar focus:ring-2 focus:ring-bar/40"
            >
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          {groups.status === 'loading' ? (
            <div aria-busy="true">
              <span role="status" className="sr-only">
                Loading your groups
              </span>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 3 }, (_, i) => (
                  <GroupCardSkeleton key={i} />
                ))}
              </div>
            </div>
          ) : (
            <>
              <p role="status" className="mt-0 mb-2 text-sm font-bold text-mute">
                {visible.length === 1 ? '1 group' : `${visible.length} groups`}
                {query.trim() ? ` matching “${query.trim()}”` : ''}
              </p>
              {visible.length > 0 ? (
                <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
                  {visible.map((g) => (
                    <li key={g.id}>
                      <GroupCard group={g} myUserId={user?.id ?? null} />
                    </li>
                  ))}
                </ul>
              ) : (
                <Card>
                  <NoMatches
                    query={query.trim()}
                    status={status}
                    onClear={() => update({ q: '', status: 'all' })}
                    onCreate={openCreateGroup}
                  />
                </Card>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

function NoMatches({
  query,
  status,
  onClear,
  onCreate,
}: {
  query: string
  status: GroupStatusFilter
  onClear: () => void
  onCreate: () => void
}) {
  if (query) {
    return (
      <EmptyState emoji="🔎" title={`No groups match “${query}”`} action={<Button onClick={onClear}>Clear search</Button>}>
        {status === 'all' ? 'Try a different name.' : `Searching ${status} groups only. Try a different name, or search all groups.`}
      </EmptyState>
    )
  }
  if (status === 'archived') {
    return (
      <EmptyState emoji="🗃️" title="No archived groups">
        When a trip ends or a flat-share wraps up, archive its group to keep your list tidy. It will show up here.
      </EmptyState>
    )
  }
  return (
    <EmptyState
      emoji="🗃️"
      title="No active groups"
      action={
        <Button variant="pink" onClick={onCreate} aria-haspopup="dialog">
          <PlusIcon /> New group
        </Button>
      }
    >
      All your groups are archived. Start a new one, or restore one from Archived.
    </EmptyState>
  )
}
