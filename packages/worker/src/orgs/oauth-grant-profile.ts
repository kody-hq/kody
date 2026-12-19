import { loadProfileChain } from '#worker/profiles/store.ts'
import { profileStatus } from '#worker/profiles/rules.ts'

export async function loadActiveGrantProfile(
	db: D1Database,
	input: { orgId: string; profileId: string; personId: string },
): Promise<Array<string> | null> {
	const rows = await loadProfileChain(db, input)
	if (
		rows[0]?.parent_profile_id !== null ||
		rows.at(-1)?.id !== input.profileId ||
		rows.some(
			(row) => row.acting_user_id !== input.personId || row.package_app_id,
		) ||
		profileStatus(rows, new Date().toISOString()) !== 'active'
	)
		return null
	return rows.map((row) => row.id)
}
