import { listTeams } from '#worker/orgs/org-teams-list.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	sectionDefaults,
	type ChatLayout,
	type InvitePreset,
} from '#universal/chat-sections.ts'
import {
	hasOwnerAuthority,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'

export function isChatSettingsSession(request: RequestContext) {
	return (
		request.credential.kind === 'session' &&
		!request.credential.profileId &&
		!request.credential.scopes &&
		request.attribution.kind === 'user'
	)
}

export function canOrganizeChat(
	request: RequestContext,
	access: EffectivePermissions,
) {
	return isChatSettingsSession(request) && hasOwnerAuthority(access)
}

/** The directory has already applied per-room access, profile and credential checks.
 * Organizers see all sections. Other viewers need a visible room in the section. */
export async function readChatLayout(
	db: D1Database,
	request: RequestContext,
	access: EffectivePermissions,
	visible: Array<ChatRoomSummary>,
): Promise<ChatLayout> {
	const canOrganize = canOrganizeChat(request, access)
	const orgId = request.org.id
	const ids = visible
		.filter((room) => room.kind === 'room')
		.map((room) => room.id)
	const [settings, sections] = await db.batch([
		db
			.prepare(`SELECT id, section_id, inherit_permissions, topic, settings_revision
			 FROM chat_rooms
			 WHERE org_id = ? AND kind = 'room' AND deleted_at IS NULL
			   AND settings_revision > 0 AND id IN (SELECT value FROM json_each(?))`)
			.bind(orgId, JSON.stringify(ids)),
		db
			.prepare(
				`SELECT id, name, revision, invite_preset, defaults_json
				 FROM chat_sections WHERE org_id = ? ORDER BY position, id`,
			)
			.bind(orgId),
	])
	const layout: ChatLayout = { canOrganize, sections: [], rooms: {} }
	const shown = new Set<string>()
	for (const row of settings!.results as Array<{
		id: string
		section_id: string | null
		inherit_permissions: number
		topic: string
		settings_revision: number
	}>) {
		layout.rooms[row.id] = {
			sectionId: row.section_id,
			synced: row.inherit_permissions === 1,
			topic: row.topic,
			revision: row.settings_revision,
		}
		if (row.section_id) shown.add(row.section_id)
	}
	for (const row of sections!.results as Array<{
		id: string
		name: string
		revision: number
		invite_preset: InvitePreset
		defaults_json: string
	}>) {
		if (!canOrganize && !shown.has(row.id)) continue
		layout.sections.push({
			id: row.id,
			name: row.name,
			revision: canOrganize ? row.revision : 0,
			invitePreset: row.invite_preset,
			...(canOrganize
				? { rules: sectionDefaults.parse(JSON.parse(row.defaults_json)) }
				: {}),
		})
	}
	const idsToName = [
		...new Set(
			layout.sections.flatMap(
				(section) =>
					section.rules?.flatMap((rule) =>
						rule.teamId ? [rule.teamId] : [],
					) ?? [],
			),
		),
	]
	if (idsToName.length) {
		const teams = await listTeams(db, orgId, idsToName)
		layout.teamNames = Object.fromEntries(
			teams.map((team) => [team.id, team.name]),
		)
	}
	return layout
}
