import { mockEffect } from './effect-mocks.test-support.ts'
import { afterEach, expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({
	request: new Request('https://kody.test/_serverFn/org', { method: 'POST' }),
	write: vi.fn(async (_input: unknown) => ({
		data: { ok: true },
		status: 200,
	})),
	scope: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let validate: (data: unknown) => unknown
		const builder = {
			validator(
				schema:
					| { parse: (data: unknown) => unknown }
					| ((data: unknown) => unknown),
			) {
				validate =
					typeof schema === 'function' ? schema : (data) => schema.parse(data)
				return builder
			},
			handler(run: (input: { data: unknown }) => unknown) {
				return (input: { data: unknown }) => run({ data: validate(input.data) })
			},
		}
		return builder
	},
}))
vi.mock('./mutation-context.ts', () => ({
	withWebsiteMutation: mockEffect(
		async (options: unknown, run: (context: unknown) => unknown) => {
			state.scope(options)
			return run({ request: state.request, env: {}, user: {} })
		},
	),
}))
vi.mock('../../src/app/handlers/org-members.ts', () => ({
	setOrganizationMemberRole: mockEffect(state.write),
	removeOrganizationMember: mockEffect(state.write),
	inviteOrganizationMember: mockEffect(state.write),
	createOrganizationInviteLink: mockEffect(state.write),
	revokeOrganizationInviteLink: mockEffect(state.write),
}))
vi.mock('../../src/app/handlers/org-settings.ts', () => ({
	updateOrganizationProfile: mockEffect(state.write),
	deleteOrganization: mockEffect(state.write),
	removeOrganizationPhoto: mockEffect(state.write),
	saveOrganizationPhoto: mockEffect(state.write),
	addOrganizationDomain: mockEffect(state.write),
	syncOrganizationDomain: mockEffect(state.write),
	deleteOrganizationDomain: mockEffect(state.write),
}))
import { setOrganizationMemberRole } from './org-mutations.ts'
import { saveOrganizationAvatar } from './org-settings-mutations.ts'
afterEach(() => vi.clearAllMocks())
test('named member write validates role and retains explicit org plus original audit request', async () => {
	await setOrganizationMemberRole({
		data: { orgSlug: 'team-a', userId: 'person-a', role: 'billing' },
	})
	expect(state.scope).toHaveBeenCalledWith({ scope: { orgSlug: 'team-a' } })
	expect(state.write).toHaveBeenCalledWith(
		expect.objectContaining({
			request: state.request,
			orgSlug: 'team-a',
			userId: 'person-a',
			role: 'billing',
		}),
	)
	expect(state.write.mock.calls[0]?.[0]).not.toHaveProperty('body')
	expect(() =>
		setOrganizationMemberRole({
			data: {
				orgSlug: 'team-a',
				userId: 'person-a',
				role: 'superuser' as 'billing',
			},
		}),
	).toThrow(/Invalid/)
	expect(state.write).toHaveBeenCalledTimes(1)
})
test('multipart avatar preserves file and rejects missing org before acquiring a lease', async () => {
	const form = new FormData()
	form.set('orgSlug', 'team-a')
	const avatar = new File(['png'], 'avatar.png', { type: 'image/png' })
	form.set('avatar', avatar)
	await saveOrganizationAvatar({ data: form })
	expect(state.write).toHaveBeenCalledWith(
		expect.objectContaining({
			request: state.request,
			orgSlug: 'team-a',
			avatar,
		}),
	)
	expect(() => saveOrganizationAvatar({ data: new FormData() })).toThrow(
		/Invalid/,
	)
	expect(state.scope).toHaveBeenCalledTimes(1)
})
