import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type * as EmailDestinations from '#worker/email/destinations.ts'
import {
	loadEmailList,
	loadEmailDestinations,
} from '../../../start/server/email.ts'
import { readAccountEmailData } from '#app/account-email-data.ts'
import {
	listEmailNotificationDestinations,
	maxAdditionalEmailNotificationDestinations,
} from '#worker/email/destinations.ts'
import { identityEmailDestinationId } from '#universal/email-destinations.ts'

const state = vi.hoisted(() => ({
	collection: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	authenticate: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	env: { APP_DB: {}, SENTRY_ENVIRONMENT: 'test' },
	request: new Request('https://example.com/_serverFn/read'),
}))
vi.mock(
	'../../../start/server/collection-context.ts',
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import('../../../start/server/collection-context.ts')
		>()),
		loadScopedCollection: state.collection,
	}),
)
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof import('cloudflare:workers')>()),
	env: state.env,
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => state.request,
	setResponseHeader: vi.fn(),
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => state.env }))
vi.mock('#app/page-auth.ts', () => ({
	requireAuthenticatedPageUser: state.authenticate,
}))

vi.mock('#app/account-email-data.ts', () => ({
	readAccountEmailData: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#worker/email/destinations.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EmailDestinations>()
	return {
		...actual,
		listEmailNotificationDestinations: vi.fn<(...args: Array<any>) => any>(() =>
			Effect.succeed(undefined),
		),
	}
})

vi.mock('@tanstack/react-start', async () => ({
	createServerFn: (
		await import('#worker/test-support/start-server-function.ts')
	).createTestServerFn,
	createServerOnlyFn: <T>(fn: T) => fn,
}))
test('email server resources return independent message lists and actor destinations', async () => {
	const user = {
		sessionUserId: '42',
		userId: 42,
		username: 'test-user',
		email: 'user@example.com',
		emailVerified: true,
		displayName: 'user',
		roles: ['user'],
		permissions: [],
		artifactOwnerIds: [],
		mcpUser: {
			userId: ownerIdFromStored('stable-user-1'),
			email: 'user@example.com',
			username: 'test-user',
			displayName: 'user',
		},
	}
	state.authenticate.mockReturnValue(Effect.succeed(user))
	vi.mocked(readAccountEmailData).mockReturnValue(
		Effect.succeed({
			ok: true,
			emailVerified: true,
			email: 'user@example.com',
			username: 'test-user',
			inboxAddress: 'test-user@inbox.example.com',
			verificationMessage: null,
			outboundDeliveryPausedAt: null,
			inboxes: [],
			messages: [],
			selectedMessage: null,
			usage: null,
			page: 1,
			pageSize: 25,
			total: 0,
			query: '',
			view: 'inbox',
		}),
	)
	vi.mocked(listEmailNotificationDestinations).mockReturnValue(
		Effect.succeed([
			{
				id: identityEmailDestinationId,
				email: 'user@example.com',
				kind: 'identity',
				verified: true,
				isDefault: true,
				canRemove: false,
			},
		]),
	)

	const [payload, destinations] = await Promise.all([
		loadEmailList({
			data: {
				org: null,
				query: '',
				view: 'inbox',
				page: 1,
				pageSize: 25,
			},
		}),
		loadEmailDestinations(),
	])
	expect(state.authenticate).toHaveBeenCalledWith(state.request, state.env, {
		redirectTo: '/account/email?q=&page=1&pageSize=25',
	})
	expect(state.authenticate).toHaveBeenCalledWith(state.request, state.env, {
		redirectTo: '/account/email',
	})
	expect(listEmailNotificationDestinations).toHaveBeenCalledWith(
		expect.objectContaining({
			dbUserId: 42,
			accountEmail: 'user@example.com',
			accountEmailVerified: true,
		}),
	)
	const response = { payload, destinations }
	expect(response.payload).not.toHaveProperty('selectedMessage')
	expect(response).toMatchObject({
		payload: expect.objectContaining({
			ok: true,
			email: 'user@example.com',
		}),
		destinations: {
			ok: true,
			destinations: [
				expect.objectContaining({
					id: identityEmailDestinationId,
					email: 'user@example.com',
				}),
			],
			additionalLimit: maxAdditionalEmailNotificationDestinations,
			additionalRemaining: maxAdditionalEmailNotificationDestinations,
		},
	})
})

test('org inbox passes explicit filters and never derives selection from a request URL', async () => {
	state.collection.mockReturnValue(
		Effect.succeed({
			bindings: { APP_DB: {} },
			user: { userId: 42 },
			request: new Request('https://example.com/_serverFn/read?selected=other'),
		}),
	)
	vi.mocked(readAccountEmailData).mockReturnValue(
		Effect.succeed({
			selectedMessage: null,
		} as Effect.Success<ReturnType<typeof readAccountEmailData>>),
	)
	await loadEmailList({
		data: {
			org: 'team',
			query: ' subject ',
			view: 'spam',
			page: 3,
			pageSize: 50,
		},
	})
	expect(state.collection).toHaveBeenLastCalledWith({
		orgSlug: 'team',
		section: 'email',
		returnTo: '/@team/-/email?q=subject&page=3&pageSize=50&view=spam',
	})
	expect(readAccountEmailData).toHaveBeenLastCalledWith({
		env: { APP_DB: {} },
		user: { userId: 42 },
		query: 'subject',
		view: 'spam',
		page: 3,
		pageSize: 50,
	})
})
