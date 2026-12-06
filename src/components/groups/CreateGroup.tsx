import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../../auth/context'
import { createGroup } from '../../lib/groups'
import { Modal } from '../Modal'
import { useToast } from '../Toast'
import { GroupForm, type GroupFormInitial } from './GroupForm'

type CreateGroupContextValue = { openCreateGroup: () => void }

const CreateGroupContext = createContext<CreateGroupContextValue>({ openCreateGroup: () => {} })

export function useCreateGroup(): CreateGroupContextValue {
  return useContext(CreateGroupContext)
}

const NEW_GROUP: GroupFormInitial = { name: '', emoji: '🏖️', theme: 'peach', description: null }

function newRequestId(): string {
  return crypto.randomUUID()
}

/**
 * "Create group" from anywhere in the app (dashboard, groups page, the + sheet). On success it opens
 * the new group. Each opening of the form gets one request id, so a double click or a retry after a
 * lost response can never create two groups.
 */
export function CreateGroupProvider({ children }: { children: ReactNode }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  // Remounts the form with fresh fields each time it opens.
  const [session, setSession] = useState(0)
  const requestId = useRef(newRequestId())

  const openCreateGroup = useCallback(() => {
    requestId.current = newRequestId()
    setSession((s) => s + 1)
    setOpen(true)
  }, [])

  const value = useMemo(() => ({ openCreateGroup }), [openCreateGroup])

  return (
    <CreateGroupContext.Provider value={value}>
      {children}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        variant="sheet"
        title="Create a group"
        description="For a trip, a flat, family or the office: anyone you share costs with."
      >
        <GroupForm
          key={session}
          initial={NEW_GROUP}
          submitLabel="Create group"
          busyLabel="Creating…"
          onCancel={() => setOpen(false)}
          onSubmit={async (values) => {
            const id = await createGroup(client, values, requestId.current)
            setOpen(false)
            toast.show(`${values.emoji} ${values.name} is ready`)
            navigate(`/app/groups/${id}`)
          }}
        />
      </Modal>
    </CreateGroupContext.Provider>
  )
}
