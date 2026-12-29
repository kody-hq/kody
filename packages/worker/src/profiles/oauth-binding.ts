import type {
	OAuthAuthorizeConsentOrg,
	OAuthConsentProfile,
} from '#universal/loader-data.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { readGrantProfileId } from '#worker/orgs/oauth-grant.ts'
import { chainExpiry, profileStatus, type ProfileRow } from './rules.ts'
import {
	listProfileRows,
	loadProfileChain,
	loadProfileGrants,
} from './store.ts'

export const unavailableOAuthProfileMessage =
	'Choose an active profile you own in this organization, or choose Full account.'

export function readOAuthProfileForm(form: FormData) {
	const value = form.get('profile_id')
	return typeof value === 'string' ? value.trim() || null : value ? '' : null
}

function ownedChain(chain: ReadonlyArray<ProfileRow>, personId: string) {
	return (
		chain.length > 0 &&
		chain.every(
			(row, index) =>
				row.owner_kind === 'person' &&
				row.acting_user_id === personId &&
				!row.package_app_id &&
				row.parent_profile_id === (chain[index - 1]?.id ?? null),
		)
	)
}

async function isGuest(db: D1Database, personId: string) {
	const guest = await db
		.prepare(
			'SELECT 1 FROM users WHERE stable_user_id = ? AND guest_expires_at IS NOT NULL AND deleted_at IS NULL',
		)
		.bind(personId)
		.first()
	return guest !== null
}

export async function addOAuthConsentProfiles(
	db: D1Database,
	orgs: ReadonlyArray<OAuthAuthorizeConsentOrg>,
	accessible: ReadonlyArray<{ id: string; slug: string }>,
	personId: string,
): Promise<Array<OAuthAuthorizeConsentOrg>> {
	if (orgs.length === 0 || (await isGuest(db, personId))) return [...orgs]
	const now = new Date().toISOString()
	const bySlug = new Map(accessible.map((org) => [org.slug, org.id]))
	return Promise.all(
		orgs.map(async (org) => {
			const orgId = bySlug.get(org.slug)
			if (!orgId) return org
			const rows = await listProfileRows(db, { orgId, actingUserId: personId })
			if (rows.length === 0) return org
			const children = new Map<string | null, Array<ProfileRow>>()
			for (const row of rows) {
				const siblings = children.get(row.parent_profile_id) ?? []
				siblings.push(row)
				children.set(row.parent_profile_id, siblings)
			}
			const profiles: Array<OAuthConsentProfile> = []
			const grants = await loadProfileGrants(db, {
				orgId: null,
				profileIds: rows.map((row) => row.id),
			})
			function visit(parent: ReadonlyArray<ProfileRow>) {
				for (const row of children.get(parent.at(-1)?.id ?? null) ?? []) {
					const chain = [...parent, row]
					if (
						!ownedChain(chain, personId) ||
						profileStatus(chain, now) !== 'active'
					)
						continue
					profiles.push({
						id: row.id,
						name: row.name,
						parentProfileId: row.parent_profile_id,
						grantCount: grants.get(row.id)?.length ?? 0,
						expiresAt: chainExpiry(chain),
					})
					visit(chain)
				}
			}
			visit([])
			return profiles.length ? { ...org, profiles } : org
		}),
	)
}

export async function loadOAuthProfile(
	db: D1Database,
	input: { orgId: string; personId: string; profileId: string },
) {
	const chain = await loadProfileChain(db, input)
	const leaf = chain.at(-1)
	if (leaf?.id !== input.profileId || !ownedChain(chain, input.personId))
		return null
	return {
		chain,
		name: leaf.name,
		status: profileStatus(chain, new Date().toISOString()),
	}
}

export async function canApproveOAuthProfile(
	db: D1Database,
	input: { orgId: string; personId: string; profileId: string },
) {
	return runOnD1Primary(
		async () =>
			(await loadOAuthProfile(db, input))?.status === 'active' &&
			!(await isGuest(db, input.personId)),
	)
}

export async function resolveOAuthGrantProfile(
	db: D1Database,
	input: { orgId: string; personId: string; grantProps: unknown },
): Promise<
	{ profileId: string; profileChain: Array<string> } | { error: string } | null
> {
	const profileId = readGrantProfileId(input.grantProps)
	if (profileId === null) return null
	const profile = await runOnD1Primary(() =>
		loadOAuthProfile(db, { ...input, profileId }),
	)
	if (profile?.status !== 'active') {
		const name = profile?.name || profileId
		return {
			error: `The agent profile${name ? ` "${name}"` : ''} for this connection is inactive or unavailable. Reconnect and choose an active profile.`,
		}
	}
	return { profileId, profileChain: profile.chain.map((row) => row.id) }
}
