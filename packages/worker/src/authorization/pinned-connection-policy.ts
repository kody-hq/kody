import { AuthorizationUnavailableError } from './authorization-unavailable.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { retryAuthorizationRead } from './d1-read-retry.ts'
import { grantSubjectMatchSql } from './grant-subjects.ts'
import { liveGrantRowSubjects } from './access-compile.ts'

export const pinnedConnectionExplicitPermissions: ReadonlySet<OrgPermission> =
	new Set([
		'integration:use',
		'integration:read',
		'integration:write',
		'integration:delete',
		'integration:manage_access',
	])

export type PinnedConnectionPermissions = ReadonlyMap<
	string,
	ReadonlySet<string>
>

export async function loadPinnedConnectionPermissions(
	db: D1Database,
	request: RequestContext,
	credentialId?: string,
): Promise<PinnedConnectionPermissions> {
	const personId = request.actor?.userId
	const read = () => {
		const match =
			personId &&
			grantSubjectMatchSql({
				subjects: liveGrantRowSubjects,
				personId,
				boundOrgId: request.org.id,
			})
		return db
			.prepare(
				`SELECT i.id, gp.permission
		FROM user_integrations i
		LEFT JOIN grants g ON g.org_id = i.user_id AND g.resource_id = i.id
			AND g.resource_type = 'credential' AND g.deleted_at IS NULL
			AND ${match ? match.sql : '0'}
		LEFT JOIN grant_permissions gp ON gp.grant_id = g.id
		WHERE i.user_id = ? AND i.member_connection = 1 AND i.deleted_at IS NULL
			${credentialId === undefined ? '' : 'AND i.id = ?'}`,
			)
			.bind(
				...(match ? match.binds : []),
				request.org.id,
				...(credentialId === undefined ? [] : [credentialId]),
			)
			.all<{ id: string; permission: string | null }>()
	}
	let result: Awaited<ReturnType<typeof read>>
	try {
		result = await retryAuthorizationRead(read)
	} catch (cause) {
		throw new AuthorizationUnavailableError({ cause })
	}
	const permissions = new Map<string, Set<string>>()
	for (const row of result.results ?? []) {
		const allowed = permissions.get(row.id) ?? new Set<string>()
		if (row.permission) allowed.add(row.permission)
		permissions.set(row.id, allowed)
	}
	return permissions
}
