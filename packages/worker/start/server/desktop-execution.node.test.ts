import { mockEffect } from './effect-mocks.test-support.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	pageFixture,
	contextFixture,
} from '../test-support/execution-contexts-fixtures.ts'
const state = vi.hoisted(() => ({
	signedIn: true,
	username: 'jane',
	page: vi.fn(),
	set: vi.fn(),
	attach: vi.fn(),
	mutation: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let schema: { parse: (input: unknown) => unknown }
		const builder = {
			validator(value: typeof schema) {
				schema = value
				return builder
			},
			handler(fn: (input: { data: unknown }) => unknown) {
				return (input: { data: unknown }) =>
					fn({ data: schema.parse(input.data) })
			},
		}
		return builder
	},
}))
vi.mock('./mutation-context.ts', () => ({
	withWebsiteMutation: mockEffect(
		(options: unknown, write: (input: unknown) => unknown) => {
			state.mutation(options)
			if (!state.signedIn) throw new Error('Please sign in again.')
			return write({
				env: {},
				request: new Request('https://kody.test'),
				user: { username: state.username },
			})
		},
	),
}))
vi.mock('../../src/app/handlers/execution-contexts.ts', () => ({
	loadExecutionContextsPageData: mockEffect(state.page),
	setExecutionChainForUser: mockEffect(state.set),
	attachExecutionContextForUser: mockEffect(state.attach),
}))
import { putDesktopExecutionFirst } from './execution-contexts.ts'
const data = { orgSlug: 'jane', username: 'jane', contextId: 'ec_laptop' }
beforeEach(() => {
	vi.clearAllMocks()
	state.signedIn = true
	state.username = 'jane'
	state.page.mockResolvedValue({
		...pageFixture({ personalOrg: true, selected: contextFixture() }),
		chain: {
			entries: [{ kind: 'cloud' }],
			strict: false,
			updatedAt: 'test-revision',
			updatedBy: 'jane',
		},
	})
	state.set.mockResolvedValue({ ok: true, chain: {}, unutilized: null })
	state.attach.mockResolvedValue({ ok: true })
})
test('private desktop chain setup authenticates, scopes the mutation, and uses the current chain version', async () => {
	await putDesktopExecutionFirst({ data })
	expect(state.page).toHaveBeenCalledWith(
		expect.objectContaining({ contextId: 'ec_laptop', cursor: null }),
	)
	expect(state.mutation).toHaveBeenCalledWith({
		scope: { orgSlug: 'jane', requireMembership: false },
	})
	expect(state.set).toHaveBeenCalledWith(
		expect.objectContaining({
			orgSlug: 'jane',
			ifMatch: 'test-revision',
			entries: expect.arrayContaining([{ kind: 'context', id: 'ec_laptop' }]),
		}),
	)
	expect(state.set.mock.calls[0]![0].entries[0]).toEqual({
		kind: 'context',
		id: 'ec_laptop',
	})
})
test('signed-out, switched-account, foreign, and revoked registrations cannot update a chain', async () => {
	state.signedIn = false
	await expect(putDesktopExecutionFirst({ data })).rejects.toThrow('sign in')
	state.signedIn = true
	state.username = 'sam'
	await expect(putDesktopExecutionFirst({ data })).rejects.toThrow('changed')
	state.username = 'jane'
	for (const context of [
		contextFixture({ operator: { handle: 'sam' } }),
		contextFixture({ status: 'revoked' }),
	]) {
		state.page.mockResolvedValue(
			pageFixture({ personalOrg: true, selected: context }),
		)
		await expect(putDesktopExecutionFirst({ data })).rejects.toThrow(
			'not registered',
		)
	}
	expect(state.set).not.toHaveBeenCalled()
})
test('chain conflicts surface instead of overwriting a concurrent edit', async () => {
	state.set.mockResolvedValue({
		ok: false,
		message: 'Your chain changed. Reload and try again.',
	})
	await expect(putDesktopExecutionFirst({ data })).rejects.toThrow(
		'chain changed',
	)
	expect(state.set).toHaveBeenCalledTimes(1)
})

test('desktop setup cannot change team chains or run with the experiment disabled', async () => {
	for (const page of [
		pageFixture({ personalOrg: false }),
		{ enabled: false, orgSlug: 'jane' },
	]) {
		state.page.mockResolvedValue(page)
		await expect(putDesktopExecutionFirst({ data })).rejects.toThrow(
			'personal workspace',
		)
	}
	state.page.mockResolvedValue(
		pageFixture({
			selected: contextFixture({
				ownerOrg: { id: 'org_other', slug: 'other' },
			}),
		}),
	)
	await expect(putDesktopExecutionFirst({ data })).rejects.toThrow(
		'not registered',
	)
	expect(state.set).not.toHaveBeenCalled()
})

test('managing setup from a team org attaches the personal registration and puts it first there', async () => {
	state.page.mockImplementation(async (input: { orgSlug: string }) =>
		input.orgSlug === 'acme'
			? {
					...pageFixture({ personalOrg: false }),
					orgSlug: 'acme',
					chain: {
						entries: [{ kind: 'context', id: 'ec_build' }, { kind: 'cloud' }],
						strict: true,
						updatedAt: 'acme-revision',
						updatedBy: 'jane',
					},
				}
			: {
					...pageFixture({ personalOrg: true, selected: contextFixture() }),
					chain: {
						entries: [{ kind: 'context', id: 'ec_laptop' }, { kind: 'cloud' }],
						strict: false,
						updatedAt: 'test-revision',
						updatedBy: 'jane',
					},
				},
	)
	await putDesktopExecutionFirst({ data: { ...data, targetOrgSlug: 'acme' } })
	expect(state.mutation).toHaveBeenCalledWith({
		scope: { orgSlug: 'jane', requireMembership: false },
	})
	expect(state.attach).toHaveBeenCalledWith(
		expect.objectContaining({
			orgSlug: 'jane',
			contextId: 'ec_laptop',
			targetOrgSlug: 'acme',
		}),
	)
	expect(state.set).toHaveBeenCalledTimes(1)
	expect(state.set).toHaveBeenCalledWith(
		expect.objectContaining({
			orgSlug: 'acme',
			ifMatch: 'acme-revision',
			strict: true,
			entries: [
				{ kind: 'context', id: 'ec_laptop' },
				{ kind: 'context', id: 'ec_build' },
				{ kind: 'cloud' },
			],
		}),
	)
})

test('a team attach never runs for a foreign registration, and attach failures stop before the chain', async () => {
	state.page.mockResolvedValue(
		pageFixture({
			personalOrg: true,
			selected: contextFixture({ operator: { handle: 'sam' } }),
		}),
	)
	await expect(
		putDesktopExecutionFirst({ data: { ...data, targetOrgSlug: 'acme' } }),
	).rejects.toThrow('not registered')
	expect(state.attach).not.toHaveBeenCalled()
	state.page.mockImplementation(async (input: { orgSlug: string }) =>
		input.orgSlug === 'acme'
			? pageFixture({ personalOrg: false })
			: pageFixture({ personalOrg: true, selected: contextFixture() }),
	)
	state.attach.mockResolvedValue({
		ok: false,
		error: 'not_found',
		message: 'Organization not found.',
	})
	await expect(
		putDesktopExecutionFirst({ data: { ...data, targetOrgSlug: 'acme' } }),
	).rejects.toThrow('Organization not found')
	expect(state.set).not.toHaveBeenCalled()
})

test('a team attach never runs when the target org has execution contexts off', async () => {
	state.page.mockImplementation(async (input: { orgSlug: string }) =>
		input.orgSlug === 'acme'
			? { ...pageFixture({ personalOrg: false }), enabled: false }
			: pageFixture({ personalOrg: true, selected: contextFixture() }),
	)
	await expect(
		putDesktopExecutionFirst({ data: { ...data, targetOrgSlug: 'acme' } }),
	).rejects.toThrow('not available in @acme')
	expect(state.attach).not.toHaveBeenCalled()
	expect(state.set).not.toHaveBeenCalled()
})
