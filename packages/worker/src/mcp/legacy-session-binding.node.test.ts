import { expect, test } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContextWire } from './context.ts'
import {
	legacyMcpSessionBinding,
	matchesLegacyMcpSessionBinding,
	rejectMismatchedLegacyMcpSession,
} from './legacy-session-binding.ts'

function props(
	input: { orgId?: string; personId?: string; profileId?: string } = {},
) {
	return createMcpCallerContextWire({
		baseUrl: 'https://example.com',
		orgBinding: {
			org: { id: input.orgId ?? 'org', slug: 'workspace' },
			role: 'owner',
		},
		user: {
			userId: personIdFromStored(input.personId ?? 'person'),
			email: 'person@example.com',
			displayName: 'Person',
			username: 'person',
		},
		profileId: input.profileId ?? null,
	})
}

test.each([undefined, 'profile-a'])(
	'legacy sessions reuse the same binding after refresh (%s)',
	async (profileId) => {
		const caller = props(profileId ? { profileId } : {})
		const stored = legacyMcpSessionBinding(caller)
		const denied = await rejectMismatchedLegacyMcpSession({
			request: new Request('https://example.com/mcp', {
				headers: {
					'Mcp-Session-Id': 'session',
					Authorization: 'Bearer refreshed-token',
				},
			}),
			props: caller,
			checkBinding: async (key, binding) => {
				expect(key).toBe('streamable-http:session')
				return matchesLegacyMcpSessionBinding(stored, binding)
			},
		})
		expect(denied).toBeNull()
	},
)

test.each([
	{},
	{ profileId: 'profile-b' },
	{ orgId: 'other-org', profileId: 'profile-a' },
	{ personId: 'other-person', profileId: 'profile-a' },
])('legacy sessions refuse a different binding: %o', async (input) => {
	const stored = legacyMcpSessionBinding(props({ profileId: 'profile-a' }))
	const denied = await rejectMismatchedLegacyMcpSession({
		request: new Request('https://example.com/mcp', {
			headers: { 'Mcp-Session-Id': 'session' },
		}),
		props: props(input),
		checkBinding: async (_key, binding) =>
			matchesLegacyMcpSessionBinding(stored, binding),
	})
	expect(denied?.status).toBe(404)
	expect(await denied?.text()).toContain('Start a new MCP session.')
})
