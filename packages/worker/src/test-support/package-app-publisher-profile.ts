import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { recordPackageAppPublisher } from '#worker/package-runtime/package-app-authority.ts'
import {
	ensurePackageAppProfile,
	replacePackageAppProfileGrants,
} from '#worker/package-runtime/package-app-profile.ts'
import type { RequestedProfileGrant } from '#worker/profiles/rules.ts'
import { ensurePackageAppVisitTestSchema } from './package-app-visit-test-schema.ts'

type AppScope = {
	db: D1Database
	orgId: string
	packageId: string
	publisherId: string
}

/**
 * Records `publisherId` as the app's publisher and gives the app its ready
 * publisher profile, the state a real publish leaves behind. `credentials`
 * names saved credentials the app's code uses; the profile gets `secret:use`
 * on each, as a clean publish scan would grant.
 */
export async function seedPackageAppPublisherProfile(
	input: AppScope & { credentials?: ReadonlyArray<string> },
) {
	await ensurePackageAppVisitTestSchema()
	await ensureOrgsTestSchema(input.db)
	await recordPackageAppPublisher({
		db: input.db,
		scope: {
			orgId: ownerIdFromStored(input.orgId),
			packageId: input.packageId,
		},
		personId: input.publisherId,
	})
	const profile = await ensurePackageAppProfile({
		...input,
		now: new Date().toISOString(),
	})
	const grants: Array<RequestedProfileGrant> = []
	for (const name of input.credentials ?? []) {
		const grant = await credentialGrant(input.db, name)
		if (grant) grants.push(grant)
	}
	if (grants.length > 0) await grantPackageAppProfile({ ...input, grants })
	return profile
}

/** Sets the app profile's grants, as an approved publish would. */
export async function grantPackageAppProfile(
	input: AppScope & { grants: ReadonlyArray<RequestedProfileGrant> },
) {
	const row = await input.db
		.prepare(
			`SELECT profile_id FROM package_app_authority WHERE package_id = ?`,
		)
		.bind(input.packageId)
		.first<{ profile_id: string | null }>()
	if (!row?.profile_id) throw new Error('Seed the app profile first.')
	await replacePackageAppProfileGrants({
		db: input.db,
		orgId: input.orgId,
		profileId: row.profile_id,
		publisherId: input.publisherId,
		grants: input.grants,
		now: new Date().toISOString(),
	})
}

/** `secret:use` on the newest saved credential called `name`, if any. */
export async function credentialGrant(
	db: D1Database,
	name: string,
): Promise<RequestedProfileGrant | null> {
	const row = await db
		.prepare(
			`SELECT id FROM secret_entries WHERE name = ? ORDER BY rowid DESC LIMIT 1`,
		)
		.bind(name)
		.first<{ id: string }>()
	return row
		? {
				resourceType: 'credential',
				resourceId: row.id,
				permissions: ['secret:use' as OrgPermission],
			}
		: null
}
