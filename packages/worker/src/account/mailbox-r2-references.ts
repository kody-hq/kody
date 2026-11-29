import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { MailboxEnv } from '#worker/email/mailbox-client.ts'
import { listInternalUserEmailBlobReferences } from '#worker/email/mailbox-internal-read.ts'
import {
	mailboxBlobRefAttachmentCursorPrefix,
	mailboxBlobRefRawMimeCursorPrefix,
	parseMailboxBlobRefCursor,
	type MailboxBlobReference,
	type MailboxBlobReferencePage,
} from '#worker/email/mailbox-types.ts'

const mailboxBlobReferencePaginationError =
	'Mailbox blob-reference pagination did not advance.'

export type AccountMailboxEmailObjectRef = {
	surfaceId: 'email_raw_mime' | 'email_attachment_storage_key'
	binding: 'EMAIL_BLOBS'
	key: string
}

export type AccountMailboxEmailObjectSource = {
	kind: 'mailbox_email_blob'
	startAfter: string | null
	reference: MailboxBlobReference
}

export type StableAccountMailboxEmailObjectRef =
	AccountMailboxEmailObjectRef & {
		source: AccountMailboxEmailObjectSource
	}

export function mailboxBlobReferenceToAccountObjectRef(
	reference: MailboxBlobReference,
): AccountMailboxEmailObjectRef {
	return {
		surfaceId:
			reference.kind === 'raw_mime'
				? 'email_raw_mime'
				: 'email_attachment_storage_key',
		binding: 'EMAIL_BLOBS',
		key: reference.key,
	}
}

function cursorAfterMailboxBlobReference(
	reference: MailboxBlobReference,
): string {
	if (reference.kind === 'raw_mime') {
		return `${mailboxBlobRefRawMimeCursorPrefix}${reference.messageId}`
	}
	if (reference.attachmentId == null) {
		throw new Error(
			'Mailbox attachment blob reference is missing attachmentId.',
		)
	}
	return `${mailboxBlobRefAttachmentCursorPrefix}${reference.attachmentId}`
}

const assertMailboxBlobReferenceCursorAdvanced = Effect.fn(
	'account/mailbox-r2-references.assertMailboxBlobReferenceCursorAdvanced',
)(function* (input: {
	startAfter: string | null
	nextStartAfter: string | null
	seenCursors?: Set<string>
}) {
	const nextStartAfter = input.nextStartAfter
	if (
		nextStartAfter == null ||
		nextStartAfter === input.startAfter ||
		input.seenCursors?.has(nextStartAfter)
	) {
		return yield* Effect.fail(new Error(mailboxBlobReferencePaginationError))
	}
	yield* Effect.gen(function* () {
		const current = parseMailboxBlobRefCursor(input.startAfter)
		const next = parseMailboxBlobRefCursor(nextStartAfter)
		const currentPhase = current.phase === 'raw_mime' ? 0 : 1
		const nextPhase = next.phase === 'raw_mime' ? 0 : 1
		if (
			nextPhase < currentPhase ||
			(nextPhase === currentPhase && next.startAfterId <= current.startAfterId)
		) {
			return yield* Effect.fail(new Error(mailboxBlobReferencePaginationError))
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				void cause

				return yield* Effect.fail(
					new Error(mailboxBlobReferencePaginationError),
				)
			}),
		),
	)
})

const assertMailboxBlobReferencePageAdvanced = Effect.fn(
	'account/mailbox-r2-references.assertMailboxBlobReferencePageAdvanced',
)(function* (input: {
	startAfter: string | null
	page: MailboxBlobReferencePage
	seenCursors?: Set<string>
}) {
	if (!input.page.truncated) return undefined
	yield* assertMailboxBlobReferenceCursorAdvanced({
		startAfter: input.startAfter,
		nextStartAfter: input.page.nextStartAfter,
		seenCursors: input.seenCursors,
	})
})

export const listMailboxEmailObjectRefPage = Effect.fn(
	'account/mailbox-r2-references.listMailboxEmailObjectRefPage',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	pageSize: number
	startAfter: string | null
}): Effect.fn.Return<
	{
		references: Array<StableAccountMailboxEmailObjectRef>
		nextStartAfter: string | null
		truncated: boolean
	},
	unknown
> {
	const page = yield* legacy(
		'account/mailbox-r2-references.listMailboxEmailObjectRefPage.listInternalUserEmailBlobReferences',
		() => listInternalUserEmailBlobReferences(input),
	)
	yield* assertMailboxBlobReferencePageAdvanced({
		startAfter: input.startAfter,
		page,
	})
	let precedingCursor = input.startAfter
	return {
		references: page.references.map((reference) => {
			const referenceCursor = cursorAfterMailboxBlobReference(reference)
			assertMailboxBlobReferenceCursorAdvanced({
				startAfter: precedingCursor,
				nextStartAfter: referenceCursor,
			})
			const stableReference: StableAccountMailboxEmailObjectRef = {
				...mailboxBlobReferenceToAccountObjectRef(reference),
				source: {
					kind: 'mailbox_email_blob',
					startAfter: precedingCursor,
					reference,
				},
			}
			precedingCursor = referenceCursor
			return stableReference
		}),
		nextStartAfter: page.nextStartAfter,
		truncated: page.truncated,
	}
})

const visitMailboxBlobReferencePages = Effect.fn(
	'account/mailbox-r2-references.visitMailboxBlobReferencePages',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	visit: (page: MailboxBlobReferencePage) => void
}) {
	let startAfter: string | null = null
	const seenCursors = new Set<string>()
	while (true) {
		const page = yield* legacy(
			'account/mailbox-r2-references.visitMailboxBlobReferencePages.listInternalUserEmailBlobReferences',
			() =>
				listInternalUserEmailBlobReferences({
					env: input.env,
					ownerId: input.ownerId,
					pageSize: 500,
					startAfter,
				}),
		)
		input.visit(page)
		if (!page.truncated) return undefined
		yield* assertMailboxBlobReferencePageAdvanced({
			startAfter,
			page,
			seenCursors,
		})
		if (page.nextStartAfter == null) {
			return yield* Effect.fail(new Error(mailboxBlobReferencePaginationError))
		}
		seenCursors.add(page.nextStartAfter)
		startAfter = page.nextStartAfter
	}
})

export const listAllMailboxEmailObjectRefs = Effect.fn(
	'account/mailbox-r2-references.listAllMailboxEmailObjectRefs',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
}): Effect.fn.Return<Array<AccountMailboxEmailObjectRef>, unknown> {
	const references: Array<AccountMailboxEmailObjectRef> = []
	yield* visitMailboxBlobReferencePages({
		...input,
		visit: (page) => {
			references.push(
				...page.references.map(mailboxBlobReferenceToAccountObjectRef),
			)
		},
	})
	return references
})

export const countMailboxEmailObjectRefs = Effect.fn(
	'account/mailbox-r2-references.countMailboxEmailObjectRefs',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
}): Effect.fn.Return<number, unknown> {
	let count = 0
	yield* visitMailboxBlobReferencePages({
		...input,
		visit: (page) => {
			count += page.references.length
		},
	})
	return count
})

export const resolveMailboxEmailObjectRef = Effect.fn(
	'account/mailbox-r2-references.resolveMailboxEmailObjectRef',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	source: AccountMailboxEmailObjectSource
	expectedKey: string
}): Effect.fn.Return<AccountMailboxEmailObjectRef | null, unknown> {
	const page = yield* listMailboxEmailObjectRefPage({
		env: input.env,
		ownerId: input.ownerId,
		pageSize: 1,
		startAfter: input.source.startAfter,
	})
	const current = page.references[0]
	if (!current) return null
	const actual = current.source.reference
	const expected = input.source.reference
	return actual.kind === expected.kind &&
		actual.key === expected.key &&
		actual.messageId === expected.messageId &&
		actual.attachmentId === expected.attachmentId &&
		current.key === input.expectedKey
		? current
		: null
})
