// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import {
	emailListHref,
	emailSearch,
	type EmailListInput,
	type EmailListResult,
	type EmailMissingGrant,
} from '../pages/email-resources.ts'
import { readJsonRecord } from './json-value.ts'

function validateList(input: EmailListInput): EmailListInput {
	if (
		!input ||
		(input.org !== null &&
			(typeof input.org !== 'string' ||
				!input.org ||
				/[/\\?#]/.test(input.org)))
	)
		throw new Error('Invalid inbox organization')
	const search = emailSearch({
		q: input.query,
		view: input.view,
		page: input.page,
		pageSize: input.pageSize,
	})
	return {
		org: input.org,
		query: search.q.trim(),
		view: search.view,
		page: search.page,
		pageSize: search.pageSize,
	}
}
export const loadEmailList = createServerFn({ method: 'GET' })
	.validator(validateList)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* (): Effect.fn.Return<EmailListResult, unknown> {
				const { bindings, user } = yield* emailContext(
					data.org,
					emailListHref(data),
				)
				const { readAccountEmailData } = yield* loadServerModule(
					'../../src/app/account-email-data.ts',
					() => import('../../src/app/account-email-data.ts'),
				)
				const result = yield* unlessEmailReadMissing(() =>
					Effect.gen(function* () {
						return yield* legacy('readAccountEmailData', () =>
							readAccountEmailData({
								env: bindings,
								user,
								query: data.query,
								view: data.view,
								page: data.page,
								pageSize: data.pageSize,
							}),
						)
					}),
				)
				if ('missingGrant' in result) return result
				const { selectedMessage: _selectedMessage, ...list } = result
				return list
			}),
		),
	)
export const loadEmailDetail = createServerFn({ method: 'GET' })
	.validator((input: { org: string | null; messageId: string }) => {
		validateList({
			...input,
			query: '',
			view: 'inbox',
			page: 1,
			pageSize: 25,
		})
		if (typeof input.messageId !== 'string' || !input.messageId.trim())
			throw new Error('Invalid email message')
		return { org: input.org, messageId: input.messageId }
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { bindings, user } = yield* emailContext(
					data.org,
					emailListHref({
						org: data.org,
						query: '',
						view: 'inbox',
						page: 1,
						pageSize: 25,
					}),
				)
				const { loadAccountEmailDetail } = yield* loadServerModule(
					'../../src/app/account-email-data.ts',
					() => import('../../src/app/account-email-data.ts'),
				)
				const detail = yield* unlessEmailReadMissing(() =>
					Effect.gen(function* () {
						return yield* legacy('loadAccountEmailDetail', () =>
							loadAccountEmailDetail({
								env: bindings,
								user,
								messageId: data.messageId,
							}),
						)
					}),
				)
				// The list result carries the missing-grant state for the page.
				if (detail && 'missingGrant' in detail) return null
				return detail
					? {
							...detail,
							headers: detail.headers ? readJsonRecord(detail.headers) : null,
						}
					: null
			}),
		),
	)
export const loadEmailDestinations = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				// Notification destinations belong to the signed-in actor, not an org.
				const { bindings, user } = yield* emailContext(null, '/account/email')
				const {
					listEmailNotificationDestinations,
					buildEmailDestinationsLoaderData,
				} = yield* loadServerModule(
					'../../src/email/destinations.ts',
					() => import('../../src/email/destinations.ts'),
				)
				return buildEmailDestinationsLoaderData(
					yield* legacy('listEmailNotificationDestinations', () =>
						listEmailNotificationDestinations({
							db: bindings.APP_DB,
							dbUserId: user.userId,
							accountEmail: user.email,
							accountEmailVerified: user.emailVerified,
						}),
					),
				)
			}),
		),
)

const emailContext = Effect.fn('email.emailContext')(function* (
	org: string | null,
	returnTo: string,
) {
	const { loadScopedCollection, loadPersonalCollection } =
		yield* loadServerModule(
			'./collection-context.ts',
			() => import('./collection-context.ts'),
		)
	return yield* org
		? loadScopedCollection({ orgSlug: org, section: 'email', returnTo })
		: loadPersonalCollection(returnTo)
})

/**
 * Members open the Email section by role but read it only with `email:read`.
 * Return that denial as data so the page can explain the grant instead of
 * failing the route. Every other failure still throws.
 */
const unlessEmailReadMissing = Effect.fn('email.unlessEmailReadMissing')(
	function* <T>(
		read: () => Effect.Effect<T, unknown>,
	): Effect.fn.Return<T | EmailMissingGrant, unknown> {
		const { AuthorizationError } = yield* loadServerModule(
			'#worker/authorization/authorize.ts',
			() => import('#worker/authorization/authorize.ts'),
		)
		return yield* Effect.catchCause(
			Effect.gen(function* () {
				return yield* read()
			}),
			(cause1) => {
				const error = Cause.squash(cause1)
				return Effect.gen(function* () {
					if (
						error instanceof AuthorizationError &&
						error.code === 'missing_permission' &&
						error.permission === 'email:read'
					)
						return { missingGrant: 'email:read' as const }
					return yield* Effect.fail(error)
				})
			},
		)
	},
)
