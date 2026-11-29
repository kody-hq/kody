import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	createEmailInbox,
	createEmailInboxAddress,
	deleteEmailInboxAddressById,
	ensurePlatformSenderIdentity,
	getEmailInboxAddressByAddress,
	getEmailInboxById,
	getEmailInboxByName,
} from './repo.ts'
import { buildPlatformEmailAddress } from './platform-address.ts'
import type { EmailInboxAddressRecord, EmailInboxRecord } from './types.ts'

export const defaultEmailInboxName = 'default'

export type ProvisionedDefaultInbox = {
	inbox: EmailInboxRecord
	address: EmailInboxAddressRecord
}

/**
 * Ensure the user's automatic default inbox at `{username}@<platform domain>`
 * exists, together with the platform-assigned verified sender identity for
 * the same address (there is no user-facing sender verification).
 * Idempotent and race-tolerant: signup provisioning and first-inbound
 * provisioning may run concurrently, so each insert falls back to re-reading
 * the row another writer created. If a platform address still belongs to the
 * username's prior owner, the stale address row is reclaimed for the current
 * owner without moving the prior owner's inbox or messages.
 */
export const ensureDefaultEmailInbox = Effect.fn(
	'default-inbox.ensureDefaultEmailInbox',
)(function* (input: {
	db: D1Database
	// Mailbox owner, which may differ from the person who owns sender identities.
	userId: string
	actorPersonId: string
	username: string
	domain: string
}): Effect.fn.Return<ProvisionedDefaultInbox | null, unknown> {
	const address = buildPlatformEmailAddress({
		username: input.username,
		domain: input.domain,
	})
	yield* legacy('ensurePlatformSenderIdentity', () =>
		ensurePlatformSenderIdentity({
			db: input.db,
			userId: input.actorPersonId,
			email: address,
			domain: input.domain,
		}),
	)

	const readExisting = Effect.fn('default-inbox.readExisting')(function* () {
		const existingAddress = yield* legacy('getEmailInboxAddressByAddress', () =>
			getEmailInboxAddressByAddress({
				db: input.db,
				address,
			}),
		)
		if (!existingAddress) return null
		// Usernames are unique, so the platform address canonically belongs
		// to whoever holds the username now. A row owned by a different user
		// is stale (left behind by a username change); reclaim it so the
		// current owner can receive. The old owner keeps their inbox and
		// stored messages — only the routable address row moves.
		if (existingAddress.userId !== input.userId) {
			yield* legacy('deleteEmailInboxAddressById', () =>
				deleteEmailInboxAddressById({
					db: input.db,
					addressId: existingAddress.id,
				}),
			)
			return null
		}
		// The user's own disabled row was deliberately turned off; keep the
		// address unavailable instead of silently re-enabling it.
		if (!existingAddress.enabled) {
			return { conflict: true as const }
		}
		const inbox = yield* legacy('getEmailInboxById', () =>
			getEmailInboxById({
				db: input.db,
				userId: input.userId,
				id: existingAddress.inboxId,
			}),
		)
		if (!inbox) return { conflict: true as const }
		return { conflict: false as const, inbox, address: existingAddress }
	})

	const existing = yield* readExisting()
	if (existing) {
		return existing.conflict
			? null
			: { inbox: existing.inbox, address: existing.address }
	}

	let inbox = yield* legacy('getEmailInboxByName', () =>
		getEmailInboxByName({
			db: input.db,
			userId: input.userId,
			name: defaultEmailInboxName,
		}),
	)
	if (!inbox) {
		inbox = yield* Effect.gen(function* () {
			return yield* legacy('createEmailInbox', () =>
				createEmailInbox({
					db: input.db,
					userId: input.userId,
					name: defaultEmailInboxName,
					description: `Automatic inbox for ${address}`,
				}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					const existingInbox = yield* legacy('getEmailInboxByName', () =>
						getEmailInboxByName({
							db: input.db,
							userId: input.userId,
							name: defaultEmailInboxName,
						}),
					)
					if (!existingInbox) return yield* Effect.fail(error)
					return existingInbox
				}),
			),
		)
	}

	return yield* Effect.gen(function* () {
		const created = yield* legacy('createEmailInboxAddress', () =>
			createEmailInboxAddress({
				db: input.db,
				inboxId: inbox.id,
				userId: input.userId,
				address,
				localPart: input.username.trim().toLowerCase(),
				domain: input.domain,
			}),
		)
		return { inbox, address: created }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				const raced = yield* readExisting()
				if (raced) {
					return raced.conflict
						? null
						: { inbox: raced.inbox, address: raced.address }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
