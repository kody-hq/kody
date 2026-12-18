import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** Each upload owns its R2 object, even if the bytes match a previous upload. */
export async function swapAvatarKey(input: {
	env: Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS'>
	owner: 'user' | 'org'
	read: D1PreparedStatement
	write: D1PreparedStatement
	nextKey: string | null
}) {
	// Read the displaced key in the same transaction as the guarded update.
	// If D1 throws, the commit outcome may be unknown. Keep the upload intact
	// since it may be current. Owner purge sweeps the entire prefix.
	const [prior, update] = await input.env.APP_DB.batch<{
		avatar_key: string | null
	}>([input.read, input.write])
	const previous = prior!.results[0]
	if (update!.meta.changes !== 1) {
		const rejected = input.nextKey
		if (rejected) {
			await withDeadline(
				{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => input.env.COMMUNITY_ASSETS.delete(rejected),
			)
		}
		if (input.owner === 'org' && !previous) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the signed-in account resolved upstream, so a miss here is a server invariant
			throw new Error('Organization was not found.')
		}
		const action = rejected ? 'write' : 'delete'
		const owner = input.owner === 'user' ? 'account' : 'organization'
		throw new Error(
			`Avatar ${action} was rejected because ${owner} state changed.`,
		)
	}
	const previousKey = previous?.avatar_key
	if (!previousKey || previousKey === input.nextKey) return
	try {
		await withDeadline(
			{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
			() => input.env.COMMUNITY_ASSETS.delete(previousKey),
		)
	} catch (error) {
		const action = input.nextKey ? 'previous-delete' : 'delete'
		console.error(`${input.owner}-avatar-${action}-failed`, previousKey, error)
	}
}
