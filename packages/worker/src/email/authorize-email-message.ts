import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorize,
	authorizeOrgWide,
	computeEffectivePermissions,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { normalizeEmailAddress } from './address.ts'
import { getOwnerEmailMessageById } from './owner-email-reader.ts'
import { getEmailInboxAddressByAddress, getEmailInboxById } from './repo.ts'
import type { EmailMessageRecord } from './types.ts'

type EmailMessagePermission =
	| 'email:read'
	| 'email:send'
	| 'email:delete'
	| 'email:write'

function extractCandidateInboxAddresses(
	message: Pick<EmailMessageRecord, 'inboxId'> &
		Partial<
			Pick<EmailMessageRecord, 'direction' | 'fromAddress' | 'toAddresses'>
		>,
): Array<string> {
	const raw: Array<string> = []
	if (message.direction === 'outbound') {
		if (message.fromAddress) raw.push(message.fromAddress)
	} else {
		for (const entry of message.toAddresses ?? []) {
			if (typeof entry === 'string') raw.push(entry)
			else if (
				entry &&
				typeof entry === 'object' &&
				'address' in entry &&
				typeof (entry as { address?: unknown }).address === 'string'
			) {
				raw.push((entry as { address: string }).address)
			}
		}
		if (message.fromAddress) raw.push(message.fromAddress)
	}
	const normalized: Array<string> = []
	for (const candidate of raw) {
		const addr = normalizeEmailAddress(candidate)
		if (addr && !normalized.includes(addr)) normalized.push(addr)
	}
	return normalized
}

async function resolveFallbackInboxIdForMessage(input: {
	db: D1Database | undefined
	ownerId: OwnerId
	message: Pick<EmailMessageRecord, 'inboxId'> &
		Partial<
			Pick<EmailMessageRecord, 'direction' | 'fromAddress' | 'toAddresses'>
		>
}): Promise<string | null> {
	if (!input.db || typeof input.db.prepare !== 'function') return null
	for (const address of extractCandidateInboxAddresses(input.message)) {
		const inboxAddress = await getEmailInboxAddressByAddress({
			db: input.db,
			address,
		})
		if (inboxAddress && inboxAddress.userId === input.ownerId) {
			return inboxAddress.inboxId
		}
	}
	return null
}

/**
 * Checks `permission` on the inbox a stored message belongs to: a grant on
 * another inbox is not enough. For inbox-less messages, resolves the owning
 * inbox from the message's sender/recipient address when possible; if truly no
 * concrete inbox exists, falls back to Owner-only (respecting token/profile
 * scopes) or org-wide `permission`.
 */
export async function authorizeEmailMessageInbox(input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	message: Pick<EmailMessageRecord, 'inboxId'> &
		Partial<
			Pick<EmailMessageRecord, 'direction' | 'fromAddress' | 'toAddresses'>
		>
	permission: EmailMessagePermission
}) {
	const ctx = { env: input.env, request: input.request }
	const inboxId =
		input.message.inboxId ??
		(await resolveFallbackInboxIdForMessage({
			db: input.env.APP_DB,
			ownerId: input.ownerId,
			message: input.message,
		}))
	if (!inboxId) {
		if (ctx.request) {
			const effective = await computeEffectivePermissions({
				env: ctx.env,
				request: ctx.request,
			})
			const ownerAllowed =
				effective.isOwner &&
				(effective.credentialScopes === null ||
					effective.credentialScopes.has(input.permission)) &&
				!effective.profileChain?.inactive
			if (ownerAllowed) return
		}
		await authorizeOrgWide(ctx, input.permission)
		return
	}
	const inbox = await getEmailInboxById({
		db: input.env.APP_DB,
		userId: input.ownerId,
		id: inboxId,
	})
	await authorize(ctx, input.permission, {
		type: 'email',
		id: inboxId,
		orgId: input.ownerId,
		label: inbox ? `inbox "${inbox.name}"` : 'inbox',
	})
}

/**
 * Checks `permission` before looking up the message, then checks it on the
 * message's inbox. Returns null if the lookup finds no message.
 */
export async function authorizeEmailMessageChange(input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	messageId: string
	permission: EmailMessagePermission
}): Promise<EmailMessageRecord | null> {
	await authorize({ env: input.env, request: input.request }, input.permission)
	const message = await getOwnerEmailMessageById({
		env: input.env,
		ownerId: input.ownerId,
		messageId: input.messageId,
	})
	if (!message) return null
	await authorizeEmailMessageInbox({ ...input, message })
	return message
}

/**
 * The inboxes a mailbox list may show this request: null when it holds
 * `email:read` for the whole org, otherwise only the inboxes it holds a grant
 * on. Lists pass the result to the mailbox as `inboxIds`.
 */
export async function loadReadableEmailInboxIds(ctx: {
	env: Env
	request: RequestContext | null
}): Promise<Array<string> | null> {
	const scope = await loadResourceListScope(ctx, 'email:read', 'email')
	return scope.kind === 'all' ? null : [...scope.ids]
}

/**
 * Inbox filter for a mailbox list or search. With `inboxId` the request must
 * hold `email:read` on that inbox; without it the list covers every inbox the
 * request can read.
 */
export async function resolveReadableEmailInboxFilter(input: {
	env: Env
	request: RequestContext | null
	ownerId: OwnerId
	inboxId: string | null
}): Promise<{ inboxId: string | null; inboxIds: Array<string> | null }> {
	if (input.inboxId) {
		await authorizeEmailMessageInbox({
			...input,
			message: { inboxId: input.inboxId },
			permission: 'email:read',
		})
		return { inboxId: input.inboxId, inboxIds: null }
	}
	return { inboxId: null, inboxIds: await loadReadableEmailInboxIds(input) }
}
