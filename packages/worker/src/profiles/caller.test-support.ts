import type { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import type { ProfilesCaller } from './service.ts'

export const profileTestOrgId = ownerIdFromStored('org_acme')
export const profileTestUserId = personIdFromStored('user_kent')
export const profileTestManageGrant = {
	resourceType: 'org',
	resourceId: profileTestOrgId,
	permissions: ['profile:manage'],
} as const

export function seedProfileTestOrg(
	sqlite: DatabaseSync,
	role: OrgRole = 'member',
) {
	const now = new Date().toISOString()
	sqlite
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, 'acme', ?, ?)",
		)
		.run(profileTestOrgId, now, now)
	for (const id of [profileTestUserId, 'user_cole']) {
		sqlite
			.prepare(
				'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
			)
			.run(profileTestOrgId, id, role, now)
	}
}

export function profileTestCaller(
	db: D1Database,
	input: {
		userId?: string
		profileId?: string | null
		isOwner?: boolean
		role?: OrgRole | null
	} = {},
): ProfilesCaller {
	const userId = personIdFromStored(input.userId ?? profileTestUserId)
	const profileId = input.profileId ?? null
	const role =
		input.role === undefined ? (input.isOwner ? 'owner' : 'member') : input.role
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId, username: userId },
		orgBinding: { org: { id: profileTestOrgId, slug: 'acme' }, role },
	})
	return {
		env: { APP_DB: db } as Env,
		orgId: profileTestOrgId,
		request: { ...request, credential: { ...request.credential, profileId } },
		actor: { userId, profileId, isOwner: input.isOwner ?? false },
	}
}
