import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorize,
	authorizeOrgWide,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { getOwnerEmailMessageById } from './owner-email-reader.ts'
import { getEmailInboxById } from './repo.ts'
import type { EmailMessageRecord } from './types.ts'

type EmailMessagePermission =
	| 'email:read'
	| 'email:send'
	| 'email:delete'
	| 'email:write'

/**
 * Checks `permission` on the inbox a stored message belongs to: a grant on
 * another inbox is not enough. A message with no inbox needs the permission
 * org-wide.
 */
export const authorizeEmailMessageInbox = Effect.fn(
	'authorize-email-message.authorizeEmailMessageInbox',
)(function* (input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	message: Pick<EmailMessageRecord, 'inboxId'>
	permission: EmailMessagePermission
}) {
	const ctx = { env: input.env, request: input.request }
	const inboxId = input.message.inboxId
	if (!inboxId) {
		yield* legacy('authorizeOrgWide', () =>
			authorizeOrgWide(ctx, input.permission),
		)
		return
	}
	const inbox = yield* legacy('getEmailInboxById', () =>
		getEmailInboxById({
			db: input.env.APP_DB,
			userId: input.ownerId,
			id: inboxId,
		}),
	)
	yield* legacy('authorize', () =>
		authorize(ctx, input.permission, {
			type: 'email',
			id: inboxId,
			orgId: input.ownerId,
			label: inbox ? `inbox "${inbox.name}"` : 'inbox',
		}),
	)
})

/**
 * Checks `permission` before looking up the message, then checks it on the
 * message's inbox. Returns null if the lookup finds no message.
 */
export const authorizeEmailMessageChange = Effect.fn(
	'authorize-email-message.authorizeEmailMessageChange',
)(function* (input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	messageId: string
	permission: EmailMessagePermission
}): Effect.fn.Return<EmailMessageRecord | null, unknown> {
	yield* legacy('authorize', () =>
		authorize({ env: input.env, request: input.request }, input.permission),
	)
	const message = yield* legacy('getOwnerEmailMessageById', () =>
		getOwnerEmailMessageById({
			env: input.env,
			ownerId: input.ownerId,
			messageId: input.messageId,
		}),
	)
	if (!message) return null
	yield* authorizeEmailMessageInbox({ ...input, message })
	return message
})

/**
 * The inboxes a mailbox list may show this request: null when it holds
 * `email:read` for the whole org, otherwise only the inboxes it holds a grant
 * on. Lists pass the result to the mailbox as `inboxIds`.
 */
export const loadReadableEmailInboxIds = Effect.fn(
	'authorize-email-message.loadReadableEmailInboxIds',
)(function* (ctx: {
	env: Env
	request: RequestContext | null
}): Effect.fn.Return<Array<string> | null, unknown> {
	const scope = yield* legacy('loadResourceListScope', () =>
		loadResourceListScope(ctx, 'email:read', 'email'),
	)
	return scope.kind === 'all' ? null : [...scope.ids]
})

/**
 * Inbox filter for a mailbox list or search. With `inboxId` the request must
 * hold `email:read` on that inbox; without it the list covers every inbox the
 * request can read.
 */
export const resolveReadableEmailInboxFilter = Effect.fn(
	'authorize-email-message.resolveReadableEmailInboxFilter',
)(function* (input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	inboxId: string | null
}): Effect.fn.Return<
	{ inboxId: string | null; inboxIds: Array<string> | null },
	unknown
> {
	if (input.inboxId) {
		yield* authorizeEmailMessageInbox({
			...input,
			message: { inboxId: input.inboxId },
			permission: 'email:read',
		})
		return { inboxId: input.inboxId, inboxIds: null }
	}
	return { inboxId: null, inboxIds: yield* loadReadableEmailInboxIds(input) }
})
