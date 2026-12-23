import {
	orgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import {
	canSubscribeToChatNotices,
	chatSubscriberAccess,
} from './notice-audience.ts'

const orgId = ownerIdFromStored('org-1')
const room = { resource: { type: 'chat' as const, id: 'room-a', orgId } }

/** An Owner connected over OAuth as a profile with room-scoped grants. */
function profile(
	grants: Record<string, Array<OrgPermission>>,
): EffectivePermissions {
	return {
		orgId,
		permissions: new Set(orgPermissions),
		isOwner: true,
		resourcePermissions: new Map(),
		credentialScopes: null,
		profileChain: {
			inactive: null,
			layers: [
				{
					id: 'prf_bot',
					name: 'bot',
					self: true,
					orgPermissions: new Set(),
					resourcePermissions: new Map(
						Object.entries(grants).map(([id, list]) => [
							`chat:${id}`,
							new Set(list),
						]),
					),
				},
			],
		},
	}
}

test('a room-scoped profile with chat:subscribe but not chat:events sees no Chat MCP events', () => {
	const access = profile({
		'room-a': ['chat:read', 'chat:subscribe', 'chat:thread'],
	})
	expect(canSubscribeToChatNotices(access)).toBe(false)
	expect(chatSubscriberAccess(access, room)).toBe(false)
})

test('adding chat:events to the same room grant advertises and delivers Chat events', () => {
	const access = profile({ 'room-a': ['chat:read', 'chat:events'] })
	expect(canSubscribeToChatNotices(access)).toBe(true)
	expect(chatSubscriberAccess(access, room)).toBe('full')
})

test('chat:read and chat:events must be granted on the same room', () => {
	const access = profile({
		'room-a': ['chat:read'],
		'room-b': ['chat:events'],
	})
	expect(canSubscribeToChatNotices(access)).toBe(false)
	expect(chatSubscriberAccess(access, room)).toBe(false)
})

test('a spoken mention also needs chat:read_stream for that room', () => {
	const spoken = { ...room, spoken: 'mention' as const }
	expect(
		chatSubscriberAccess(
			profile({ 'room-a': ['chat:read', 'chat:events'] }),
			spoken,
		),
	).toBe(false)
	expect(
		chatSubscriberAccess(
			profile({ 'room-a': ['chat:read', 'chat:events', 'chat:read_stream'] }),
			spoken,
		),
	).toBe('full')
})
