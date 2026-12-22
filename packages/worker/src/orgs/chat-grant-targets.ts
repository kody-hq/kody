import { isChatPermission } from '#universal/chat-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { GrantView } from '#worker/orgs/access-writes.ts'
import { chatEnabled } from '#worker/chat/feature.ts'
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
	if (!ids.length || !(await chatEnabled(viewer.env.APP_DB, viewer.request)))
		return new Map<string, string>()
	return labelsForEnabledViewer(viewer, ids)
}

async function labelsForEnabledViewer(
	viewer: GrantViewer,
	ids: ReadonlyArray<string>,
) {
	const access = await computeEffectivePermissions(viewer)
	// A single action like reacting does not grant access to room metadata.
	const visible = resourceVisibility(access, 'chat', [
		'chat:read',
		'chat:manage_access',
	])
	return chatGrantTargets(viewer.env.APP_DB, access.orgId, [
		...new Set(ids.filter(visible)),
	])
}

/** A mixed org grant keeps the non-Chat permissions that the viewer can edit. */
export function grantsWithoutChat<
	T extends Pick<GrantView, 'resourceType' | 'permissions'>,
>(grants: ReadonlyArray<T>): Array<T> {
	return grants.flatMap((grant) => {
		if (grant.resourceType === 'chat') return []
		if (!grant.permissions.some(isChatPermission)) return [grant]
		const permissions = grant.permissions.filter(
			(permission) => !isChatPermission(permission),
		)
		return permissions.length ? [{ ...grant, permissions }] : []
	})
}

/** Grant lists must not expose room ids, names, or participants through member:read. */
export async function filterChatGrants(
	grants: ReadonlyArray<GrantView>,
	viewer: GrantViewer | undefined,
) {
	const ids = grants
		.filter((grant) => grant.resourceType === 'chat')
		.map((grant) => grant.resourceId)
	if (
		!ids.length &&
		!grants.some((grant) => grant.permissions.some(isChatPermission))
	)
		return { rooms: new Map<string, string>(), grants: [...grants] }
	if (!viewer || !(await chatEnabled(viewer.env.APP_DB, viewer.request)))
		return {
			rooms: new Map<string, string>(),
			grants: grantsWithoutChat(grants),
		}
	const rooms = ids.length
		? await labelsForEnabledViewer(viewer, ids)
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
