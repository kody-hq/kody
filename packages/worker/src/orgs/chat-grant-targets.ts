import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { GrantView } from '#worker/orgs/access-writes.ts'
import {
	computeEffectivePermissions,
	resourceListScope,
	resourceVisibility,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'

type GrantViewer = { env: Env; request: RequestContext }

/** Direct conversations have fixed participants and never enter a sharing picker. */
export async function chatGrantTargets(
	db: D1Database,
	orgId: string,
	ids?: ReadonlyArray<string>,
	limit = -1,
) {
	const labels = new Map<string, string>()
	if (ids?.length === 0) return labels
	const rows = await db
		.prepare(
			`SELECT id, name FROM chat_rooms
			 WHERE org_id = ? AND deleted_at IS NULL AND kind <> 'direct'
			   ${ids ? 'AND id IN (SELECT value FROM json_each(?))' : ''}
			 ORDER BY name, id LIMIT ?`,
		)
		.bind(orgId, ...(ids ? [JSON.stringify(ids)] : []), limit)
		.all<{ id: string; name: string }>()
	for (const row of rows.results) labels.set(row.id, row.name)
	return labels
}

/** member:read alone does not make other people's rooms visible. */
export async function visibleChatGrantLabels(
	viewer: GrantViewer,
	ids: ReadonlyArray<string>,
) {
	if (!ids.length) return new Map<string, string>()
	const access = await computeEffectivePermissions(viewer)
	const visible = resourceVisibility(
		access,
		'chat',
		permissionsForGrantPreset('chat', 'manage'),
	)
	return chatGrantTargets(viewer.env.APP_DB, access.orgId, [
		...new Set(ids.filter(visible)),
	])
}

/** Grant lists must not expose room ids, names, or participants through member:read. */
export async function filterChatGrants(
	grants: ReadonlyArray<GrantView>,
	viewer: GrantViewer | undefined,
) {
	const ids = grants
		.filter((grant) => grant.resourceType === 'chat')
		.map((grant) => grant.resourceId)
	const rooms = viewer
		? await visibleChatGrantLabels(viewer, ids)
		: new Map<string, string>()
	return {
		rooms,
		grants: grants.filter(
			(grant) => grant.resourceType !== 'chat' || rooms.has(grant.resourceId),
		),
	}
}

export async function chatGrantOptions(
	db: D1Database,
	access: EffectivePermissions,
	permission: 'chat:read' | 'chat:manage_access',
	limit: number,
) {
	const scope = resourceListScope(access, permission, 'chat')
	return chatGrantTargets(
		db,
		access.orgId,
		scope.kind === 'granted' ? [...scope.ids] : undefined,
		limit,
	)
}
