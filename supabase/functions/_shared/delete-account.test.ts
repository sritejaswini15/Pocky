import { describe, expect, it, vi } from 'vitest'
import { handleDeleteAccount, listAll, type DeleteAccountDeps } from './delete-account.ts'

const USER = '00000000-0000-4000-8000-000000000001'

function deps(patch: Partial<DeleteAccountDeps> = {}) {
  return {
    blockers: vi.fn(async () => []),
    listPhotos: vi.fn(async () => [`${USER}/a.jpg`, `${USER}/b.jpg`]),
    removePhotos: vi.fn(async () => {}),
    deleteUser: vi.fn(async () => {}),
    ...patch,
  } satisfies DeleteAccountDeps
}

describe('handleDeleteAccount', () => {
  it('refuses without a verified session, or without the word DELETE', async () => {
    const d = deps()
    expect((await handleDeleteAccount(null, { confirm: 'DELETE' }, d)).status).toBe(401)
    expect((await handleDeleteAccount(USER, { confirm: 'delete' }, d)).status).toBe(400)
    expect((await handleDeleteAccount(USER, null, d)).status).toBe(400)
    expect(d.deleteUser).not.toHaveBeenCalled()
  })

  it('refuses while you are still in a group, and names the groups', async () => {
    const d = deps({ blockers: vi.fn(async () => [{ id: 'g1', name: 'Goa Trip', emoji: '🏖️' }]) })
    const result = await handleDeleteAccount(USER, { confirm: 'DELETE' }, d)
    expect(result).toEqual({
      status: 409,
      body: { error: { code: 'in_groups', message: 'Leave your group before deleting your account.', groups: [{ id: 'g1', name: 'Goa Trip', emoji: '🏖️' }] } },
    })
    expect(d.removePhotos).not.toHaveBeenCalled()
    expect(d.deleteUser).not.toHaveBeenCalled()
  })

  it('removes your receipt photos (yours only, in batches), then deletes the account', async () => {
    const photos = Array.from({ length: 150 }, (_, i) => `${USER}/r${i}.jpg`)
    const order: string[] = []
    const d = deps({
      listPhotos: vi.fn(async () => [...photos, 'someone-else/x.jpg']),
      removePhotos: vi.fn(async (paths: string[]) => {
        order.push(`remove ${paths.length}`)
      }),
      deleteUser: vi.fn(async () => {
        order.push('delete')
      }),
    })
    expect(await handleDeleteAccount(USER, { confirm: 'DELETE' }, d)).toEqual({ status: 200, body: { deleted: true, photos_removed: 150 } })
    expect(order).toEqual(['remove 100', 'remove 50', 'delete'])
    expect(d.deleteUser).toHaveBeenCalledWith(USER)
  })

  it('a storage failure stops before the account is deleted', async () => {
    const d = deps({ removePhotos: vi.fn(async () => Promise.reject(new Error('storage down'))) })
    await expect(handleDeleteAccount(USER, { confirm: 'DELETE' }, d)).rejects.toThrow('storage down')
    expect(d.deleteUser).not.toHaveBeenCalled()
  })
})

describe('listAll', () => {
  it('walks folders and pages', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ name: `p${i}.jpg`, id: `id${i}` }))
    const list = vi.fn(async (prefix: string, offset: number) => {
      if (prefix === USER) return offset === 0 ? [{ name: 'receipts', id: null }, ...page.slice(0, 999)] : [{ name: 'last.jpg', id: 'x' }]
      if (prefix === `${USER}/receipts`) return [{ name: 'deep.jpg', id: 'y' }]
      return []
    })
    const paths = await listAll(list, USER)
    expect(paths).toHaveLength(1001)
    expect(paths).toContain(`${USER}/receipts/deep.jpg`)
    expect(paths).toContain(`${USER}/last.jpg`)
  })
})
