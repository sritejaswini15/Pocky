/**
 * Deleting your account (Phase 12): what the delete-account Edge Function does, minus the I/O.
 *
 *   1. Who is asking: a verified session (the function checks it with the Auth server).
 *   2. The request must say so in words: { confirm: "DELETE" }.
 *   3. Still in a group? Refused (409) with the groups: leave them first. Leaving needs a settled
 *      balance, so nobody's books are left owing to an account that's gone.
 *   4. Your receipt photos are removed from storage (everything under "<your id>/" in the private
 *      receipts bucket).
 *   5. The account is deleted (auth.admin.deleteUser). The database removes everything that is only
 *      yours with it, and keeps your past group memberships without you, as "Deleted account", so
 *      other people's books still add up (supabase/migrations/20261231120000_account_data.sql).
 */

export type BlockingGroup = { id: string; name: string; emoji: string | null }

export type DeleteAccountDeps = {
  blockers: (userId: string) => Promise<BlockingGroup[]>
  listPhotos: (userId: string) => Promise<string[]>
  removePhotos: (paths: string[]) => Promise<void>
  deleteUser: (userId: string) => Promise<void>
}

export type DeleteAccountResult =
  | { status: 200; body: { deleted: true; photos_removed: number } }
  | { status: 400 | 401 | 409 | 500; body: { error: { code: string; message: string; groups?: BlockingGroup[] } } }

export async function handleDeleteAccount(userId: string | null, body: unknown, deps: DeleteAccountDeps): Promise<DeleteAccountResult> {
  if (!userId) return { status: 401, body: { error: { code: 'unauthorized', message: 'Sign in again to delete your account.' } } }
  if (!body || typeof body !== 'object' || (body as { confirm?: unknown }).confirm !== 'DELETE') {
    return { status: 400, body: { error: { code: 'not_confirmed', message: 'Type DELETE to confirm.' } } }
  }
  const groups = await deps.blockers(userId)
  if (groups.length > 0) {
    return {
      status: 409,
      body: {
        error: {
          code: 'in_groups',
          message: `Leave ${groups.length === 1 ? 'your group' : `your ${groups.length} groups`} before deleting your account.`,
          groups,
        },
      },
    }
  }
  const photos = (await deps.listPhotos(userId)).filter((p) => p.startsWith(`${userId}/`))
  for (let i = 0; i < photos.length; i += 100) await deps.removePhotos(photos.slice(i, i + 100))
  await deps.deleteUser(userId)
  return { status: 200, body: { deleted: true, photos_removed: photos.length } }
}

type StorageEntry = { name: string; id: string | null }

/** Every file under prefix/ in a bucket, folders included (as deep as `depth`). */
export async function listAll(
  list: (prefix: string, offset: number) => Promise<StorageEntry[]>,
  prefix: string,
  depth = 4,
): Promise<string[]> {
  const out: string[] = []
  for (let offset = 0; ; offset += 1000) {
    const page = await list(prefix, offset)
    for (const entry of page) {
      const path = `${prefix}/${entry.name}`
      if (entry.id === null) {
        if (depth > 0) out.push(...(await listAll(list, path, depth - 1)))
      } else out.push(path)
    }
    if (page.length < 1000) break
  }
  return out
}
