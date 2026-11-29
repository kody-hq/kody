import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as DateTime from 'effect/DateTime'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { loadReadableEmailInboxIds } from '#worker/email/authorize-email-message.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	emailVerificationRequiredMessage,
	isAccountEmailVerified,
} from '#app/email-verification.ts'
import { toMessageDetail } from '#mcp/capabilities/email/shared.ts'
import {
	getOwnerEmailMessageById,
	listOwnerEmailAttachmentsForMessage,
	listOwnerEmailDeliveryEvents,
	listOwnerEmailMessagesPage,
} from '#worker/email/owner-email-reader.ts'
import { normalizeEmailAddress } from '#worker/email/address.ts'
import { classifyInboundEmailSender } from '#worker/email/inbound-sender.ts'
import {
	buildPlatformEmailAddress,
	getPlatformEmailDomain,
} from '#worker/email/platform-address.ts'
import {
	listEmailInboxAddressesForUser,
	listEmailInboxesForUser,
} from '#worker/email/repo.ts'
import type {
	EmailClassification,
	EmailDeliveryStatus,
	EmailDirection,
	EmailMessageRecord,
	EmailMessageView,
	EmailProcessingStatus,
} from '#worker/email/types.ts'
import { readEmailMessageViewParam } from '#universal/email-message-view.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { resolveEntitlementLimit, type PlanName } from '#universal/plans.ts'
import { listNarrowableEmailCatchAlls } from '#worker/enablements/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	getUserEntitlement,
	readCurrentEntitlementResourceUsage,
	readDailyEntitlementResourceUsage,
	type EntitlementUsageEnv,
} from '#worker/entitlements/service.ts'
import { readPagination } from '#worker/query-params.ts'
import { loadOutboundDeliveryPause } from '#worker/email/outbound-consecutive-failures.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

const accountEmailBasePath = '/account/email'
const defaultPageSize = 25
const maxPageSize = 100
const deliveryEventsLimit = 25

export type AccountEmailUsageEntry = {
	count: number
	limit: number
}

export type AccountEmailUsage = {
	plan: PlanName
	day: string
	stored_messages: AccountEmailUsageEntry
	sends_today: AccountEmailUsageEntry
	receives_today: AccountEmailUsageEntry
	max_message_bytes: number
}

export type AccountEmailInboxAddress = {
	id: string
	address: string
	enabled: boolean
	created_at: string
}

export type AccountEmailInbox = {
	id: string
	name: string
	description: string
	enabled: boolean
	addresses: Array<AccountEmailInboxAddress>
	created_at: string
	updated_at: string
}

export type AccountEmailSenderClassification =
	| 'member'
	| 'authenticated'
	| 'unverified'

export type AccountEmailNarrowCatchAll = {
	kody_id: string
	enablement_id: string
}

export type AccountEmailEnableSender = {
	sender: { kind: 'member' | 'address'; value: string }
	topic: 'email.message.received' | 'email.message.quarantined'
	org_slug: string
	packages_href: string
	packages: Array<{ kody_id: string }>
}

export type AccountEmailMessageListItem = {
	id: string
	direction: EmailDirection
	inbox_id: string | null
	thread_id: string | null
	from_address: string | null
	envelope_from: string | null
	to_addresses: Array<string>
	subject: string | null
	message_id_header: string | null
	processing_status: EmailProcessingStatus
	classification: EmailClassification
	classification_reason: string | null
	archived_at: string | null
	/** Null for outbound mail, which has no inbound sender to classify. */
	sender_classification: AccountEmailSenderClassification | null
	sender_classification_reason: string | null
	provider_message_id: string | null
	delivery_status: EmailDeliveryStatus | null
	delivery_status_at: string | null
	error: string | null
	received_at: string | null
	sent_at: string | null
	created_at: string
	updated_at: string
}

export type AccountEmailAttachment = {
	id: string
	filename: string | null
	content_type: string | null
	content_id: string | null
	disposition: string | null
	size: number | null
	storage_kind: string
	storage_key: string | null
	created_at: string
}

export type AccountEmailDeliveryEvent = {
	id: string
	event_type: string
	provider: string | null
	provider_message_id: string | null
	provider_event_id: string | null
	detail_json: string
	created_at: string
}

export type AccountEmailMessageDetail = AccountEmailMessageListItem & {
	cc_addresses: Array<string>
	bcc_addresses: Array<string>
	reply_to_addresses: Array<string>
	in_reply_to_header: string | null
	references: Array<string>
	headers: Record<string, unknown> | null
	auth_results: string | null
	text_body: string | null
	html_body: string | null
	raw_size: number | null
	attachments: Array<AccountEmailAttachment>
	delivery_events: Array<AccountEmailDeliveryEvent>
	/** Package approval for this sender. Null when the sender cannot be enabled. */
	enable_sender: AccountEmailEnableSender | null
	/**
	 * The viewer's own packages that still run this kind of mail for any
	 * authenticated sender (carried over by ADR 0074) and can be limited to
	 * this message's sender.
	 */
	narrow_catch_alls: Array<AccountEmailNarrowCatchAll>
}

/**
 * Loader payload for `/account/email`. Types live here until the integrator
 * adds `accountEmail` to `AppLoaderData`.
 */
export type AccountEmailLoaderData = {
	ok: true
	emailVerified: boolean
	email: string
	username: string
	/** Platform-assigned `{username}@<platform domain>` when configured. */
	inboxAddress: string | null
	verificationMessage: string | null
	outboundDeliveryPausedAt: string | null
	inboxes: Array<AccountEmailInbox>
	messages: Array<AccountEmailMessageListItem>
	selectedMessage: AccountEmailMessageDetail | null
	usage: AccountEmailUsage | null
	page: number
	pageSize: number
	total: number
	query: string
	view: EmailMessageView
}

export function readAccountEmailSelectedMessageId(
	requestUrl: string,
	pathMessageId?: string,
) {
	if (pathMessageId?.trim()) return pathMessageId.trim()
	const url = new URL(requestUrl, 'http://localhost')
	const detailPrefix = `${accountEmailBasePath}/`
	if (url.pathname.startsWith(detailPrefix)) {
		const segment = url.pathname.slice(detailPrefix.length)
		if (segment && !segment.includes('/')) {
			{
				const attempt = Result.try({
					try: () => {
						const messageId = decodeURIComponent(segment)
						if (messageId) return { kind: 'return', value: messageId } as const

						return { kind: 'continue' } as const
					},
					catch: (error) => error,
				})
				if (Result.isFailure(attempt)) {
					if (segment) return segment
				} else {
					if (attempt.success.kind === 'return') return attempt.success.value
				}
			}
		}
	}
	return url.searchParams.get('selected')?.trim() || null
}

export function readAccountEmailView(requestUrl: string): EmailMessageView {
	return readEmailMessageViewParam(
		new URL(requestUrl, 'http://localhost').searchParams,
	)
}

function asStringAddresses(value: Array<unknown>): Array<string> {
	return value.filter((entry): entry is string => typeof entry === 'string')
}

function messageToListItem(
	message: EmailMessageRecord,
): AccountEmailMessageListItem {
	return {
		id: message.id,
		direction: message.direction,
		inbox_id: message.inboxId,
		thread_id: message.threadId,
		from_address: message.fromAddress,
		envelope_from: message.envelopeFrom,
		to_addresses: asStringAddresses(message.toAddresses),
		subject: message.subject,
		message_id_header: message.messageIdHeader,
		processing_status: message.processingStatus,
		classification: message.classification,
		classification_reason: message.classificationReason,
		archived_at: message.archivedAt,
		sender_classification: null,
		sender_classification_reason: null,
		provider_message_id: message.providerMessageId,
		delivery_status: message.deliveryStatus,
		delivery_status_at: message.deliveryStatusAt,
		error: message.error,
		received_at: message.receivedAt,
		sent_at: message.sentAt,
		created_at: message.createdAt,
		updated_at: message.updatedAt,
	}
}

const loadUsage = Effect.fn('account-email-data.loadUsage')(function* (input: {
	db: D1Database
	env: EntitlementUsageEnv
	userId: OwnerId
	email: string | null
}): Effect.fn.Return<AccountEmailUsage, unknown> {
	const now = yield* DateTime.nowAsDate
	const entitlement = yield* legacy(
		'account-email-data.getUserEntitlement',
		() =>
			getUserEntitlement(input.db, {
				userId: input.userId,
				email: input.email,
			}),
	)
	const plan: PlanName = entitlement.plan
	const [storedMessages, sendsToday, receivesToday] = yield* Effect.all(
		[
			legacy('account-email-data.readCurrentEntitlementResourceUsage', () =>
				readCurrentEntitlementResourceUsage({
					db: input.db,
					env: input.env,
					userId: input.userId,
					resource: 'stored_email_messages',
					now,
				}),
			),
			legacy('account-email-data.readDailyEntitlementResourceUsage', () =>
				readDailyEntitlementResourceUsage({
					env: input.env,
					userId: input.userId,
					resource: 'email_sends_per_day',
					now,
				}),
			),
			legacy('account-email-data.readDailyEntitlementResourceUsage', () =>
				readDailyEntitlementResourceUsage({
					env: input.env,
					userId: input.userId,
					resource: 'email_receives_per_day',
					now,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		plan,
		day: utcDayKey(now),
		stored_messages: {
			count: storedMessages,
			limit: resolveEntitlementLimit(entitlement, 'stored_email_messages', now),
		},
		sends_today: {
			count: sendsToday,
			limit: resolveEntitlementLimit(entitlement, 'email_sends_per_day', now),
		},
		receives_today: {
			count: receivesToday,
			limit: resolveEntitlementLimit(
				entitlement,
				'email_receives_per_day',
				now,
			),
		},
		max_message_bytes: resolveEntitlementLimit(
			entitlement,
			'email_message_bytes',
			now,
		),
	}
})

const loadInboxes = Effect.fn('account-email-data.loadInboxes')(
	function* (input: {
		db: D1Database
		userId: OwnerId
	}): Effect.fn.Return<Array<AccountEmailInbox>, unknown> {
		const [inboxes, addresses] = yield* Effect.all(
			[
				legacy('account-email-data.listEmailInboxesForUser', () =>
					listEmailInboxesForUser(input),
				),
				legacy('account-email-data.listEmailInboxAddressesForUser', () =>
					listEmailInboxAddressesForUser(input),
				),
			],
			{ concurrency: 'unbounded' },
		)
		return inboxes.map((inbox) => ({
			id: inbox.id,
			name: inbox.name,
			description: inbox.description,
			enabled: inbox.enabled,
			addresses: addresses
				.filter((address) => address.inboxId === inbox.id)
				.map((address) => ({
					id: address.id,
					address: address.address,
					enabled: address.enabled,
					created_at: address.createdAt,
				})),
			created_at: inbox.createdAt,
			updated_at: inbox.updatedAt,
		}))
	},
)

type ClassifiedSender = {
	sender_classification: AccountEmailSenderClassification | null
	sender_classification_reason: string | null
	enableSender: AccountEmailEnableSender['sender'] | null
}

const classifyMessageSender = Effect.fn(
	'account-email-data.classifyMessageSender',
)(function* (input: {
	db: D1Database
	orgId: OwnerId
	message: Pick<
		EmailMessageRecord,
		'direction' | 'fromAddress' | 'envelopeFrom' | 'authResults'
	>
}): Effect.fn.Return<ClassifiedSender, unknown> {
	if (input.message.direction !== 'inbound') {
		return {
			sender_classification: null,
			sender_classification_reason: null,
			enableSender: null,
		}
	}
	const classified = yield* legacy(
		'account-email-data.classifyInboundEmailSender',
		() =>
			classifyInboundEmailSender({
				db: input.db,
				orgId: input.orgId,
				message: input.message,
			}),
	)
	switch (classified.kind) {
		case 'member':
			return {
				sender_classification: 'member',
				sender_classification_reason: 'From is a verified org member.',
				enableSender: {
					kind: 'member',
					value: String(classified.actor.userId),
				},
			}
		case 'inbox-owner': {
			const address = input.message.fromAddress
				? normalizeEmailAddress(input.message.fromAddress)
				: null
			return {
				sender_classification: 'authenticated',
				sender_classification_reason:
					'From authenticated and is not an org member.',
				enableSender: address ? { kind: 'address', value: address } : null,
			}
		}
		case 'unverified':
			return {
				sender_classification: 'unverified',
				sender_classification_reason: classified.reason,
				enableSender: null,
			}
		default: {
			const exhaustive: never = classified
			return yield* Effect.fail(
				new Error(
					`Unhandled inbound sender classification: ${String(exhaustive)}`,
				),
			)
		}
	}
})

function packagesHrefForSender(input: {
	orgSlug: string
	sender: AccountEmailEnableSender['sender']
	topic: AccountEmailEnableSender['topic']
}) {
	const params = new URLSearchParams({
		enable_sender: '1',
		sender_kind: input.sender.kind,
		sender_value: input.sender.value,
		topic: input.topic,
	})
	return `${orgResourcePath(input.orgSlug, 'repositories')}?${params.toString()}`
}

const listOrgPackageKodyIds = Effect.fn(
	'account-email-data.listOrgPackageKodyIds',
)(function* (db: D1Database, orgId: OwnerId) {
	const rows = yield* d1('account-email-data.all', () =>
		db
			.prepare(
				`SELECT kody_id FROM saved_packages
			 WHERE user_id = ?${andLiveDeletedAtSql()}
			 ORDER BY kody_id
			 LIMIT 100`,
			)
			.bind(orgId)
			.all<{ kody_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? [])
		.map((row) => row.kody_id)
		.filter((kodyId) => kodyId.length > 0)
		.map((kodyId) => ({ kody_id: kodyId }))
})

const loadSelectedMessage = Effect.fn('account-email-data.loadSelectedMessage')(
	function* (input: {
		env: Env
		stableUserId: OwnerId
		/** The signed-in person; their own catch-all rules are offered for narrowing. */
		viewerUserId: string
		orgSlug: string | null
		messageId: string
		/** Inboxes the viewer can read; null when they can read the whole mailbox. */
		readableInboxIds: ReadonlyArray<string> | null
	}): Effect.fn.Return<AccountEmailMessageDetail | null, unknown> {
		const message = yield* legacy(
			'account-email-data.getOwnerEmailMessageById',
			() =>
				getOwnerEmailMessageById({
					env: input.env,
					ownerId: input.stableUserId,
					messageId: input.messageId,
				}),
		)
		if (!message) return null
		if (
			input.readableInboxIds &&
			(!message.inboxId || !input.readableInboxIds.includes(message.inboxId))
		) {
			return null
		}
		const [attachments, deliveryEvents] = yield* Effect.all(
			[
				legacy('account-email-data.listOwnerEmailAttachmentsForMessage', () =>
					listOwnerEmailAttachmentsForMessage({
						env: input.env,
						ownerId: input.stableUserId,
						messageId: message.id,
					}),
				),
				legacy('account-email-data.listOwnerEmailDeliveryEvents', () =>
					listOwnerEmailDeliveryEvents({
						env: input.env,
						ownerId: input.stableUserId,
						messageId: message.id,
						limit: deliveryEventsLimit,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const detail = toMessageDetail(message, attachments)
		const sender = yield* classifyMessageSender({
			db: input.env.APP_DB,
			orgId: input.stableUserId,
			message,
		})
		const topic: AccountEmailEnableSender['topic'] =
			message.classification === 'quarantined'
				? 'email.message.quarantined'
				: 'email.message.received'
		const enable_sender =
			sender.enableSender && input.orgSlug && message.classification !== 'spam'
				? {
						sender: sender.enableSender,
						topic,
						org_slug: input.orgSlug,
						packages_href: packagesHrefForSender({
							orgSlug: input.orgSlug,
							sender: sender.enableSender,
							topic,
						}),
						packages: yield* listOrgPackageKodyIds(
							input.env.APP_DB,
							input.stableUserId,
						),
					}
				: null
		const narrow_catch_alls = enable_sender
			? yield* legacy('account-email-data.listNarrowableEmailCatchAlls', () =>
					listNarrowableEmailCatchAlls({
						db: input.env.APP_DB,
						orgId: input.stableUserId,
						enablerUserId: input.viewerUserId,
						topic,
					}),
				)
			: []
		return {
			...detail,
			classification: message.classification,
			classification_reason: message.classificationReason,
			sender_classification: sender.sender_classification,
			sender_classification_reason: sender.sender_classification_reason,
			enable_sender,
			narrow_catch_alls,
			delivery_events: deliveryEvents.map((event) => ({
				id: event.id,
				event_type: event.eventType,
				provider: event.provider,
				provider_message_id: event.providerMessageId,
				provider_event_id: event.providerEventId,
				detail_json: event.detailJson,
				created_at: event.createdAt,
			})),
		}
	},
)

function orgSlugFor(user: AuthenticatedUser) {
	return user.request.org.slug?.trim() || null
}

function resolveInboxAddress(input: {
	env: Env
	orgSlug: string | null
}): string | null {
	const domain = getPlatformEmailDomain(input.env)
	if (!domain || !input.orgSlug) return null
	return buildPlatformEmailAddress({
		username: input.orgSlug,
		domain,
	})
}

function emptyVerifiedShell(input: {
	user: AuthenticatedUser
	env: Env
	page: number
	pageSize: number
	query: string
	view: EmailMessageView
	emailVerified: boolean
}): AccountEmailLoaderData {
	return {
		ok: true,
		emailVerified: input.emailVerified,
		email: input.user.email,
		username: input.user.username,
		inboxAddress: resolveInboxAddress({
			env: input.env,
			orgSlug: orgSlugFor(input.user),
		}),
		verificationMessage: input.emailVerified
			? null
			: emailVerificationRequiredMessage,
		outboundDeliveryPausedAt: null,
		inboxes: [],
		messages: [],
		selectedMessage: null,
		usage: null,
		page: input.page,
		pageSize: input.pageSize,
		total: 0,
		query: input.query,
		view: input.view,
	}
}

/**
 * Personal inboxes stay behind account email verification. A team mailbox is
 * the org's: a viewer with `email:read` sees it even when their own address
 * is unverified. List and detail share this gate so they cannot disagree.
 */
const canReadAccountMailbox = Effect.fn(
	'account-email-data.canReadAccountMailbox',
)(function* (input: {
	db: D1Database
	ownerId: string
	emailVerified: boolean
}) {
	if (input.emailVerified) return true
	return !(yield* legacy('account-email-data.isPersonalOrg', () =>
		isPersonalOrg(input.db, input.ownerId),
	))
})

/** Read one message without reloading the inbox list, usage, or destinations.
 * The caller supplies an authenticated, organization-bound user. */
export const loadAccountEmailDetail = Effect.fn(
	'account-email-data.loadAccountEmailDetail',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	messageId: string
}): Effect.fn.Return<AccountEmailMessageDetail | null, unknown> {
	yield* legacy('account-email-data.authorize', () =>
		authorize({ env: input.env, request: input.user.request }, 'email:read'),
	)
	const ownerId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const emailVerified =
		input.user.emailVerified ||
		(yield* legacy('account-email-data.isAccountEmailVerified', () =>
			isAccountEmailVerified({
				db: input.env.APP_DB,
				email: input.user.email,
				stableUserId: input.user.mcpUser.userId,
			}),
		))
	if (
		!(yield* canReadAccountMailbox({
			db: input.env.APP_DB,
			ownerId,
			emailVerified,
		}))
	) {
		return null
	}
	return yield* loadSelectedMessage({
		env: input.env,
		stableUserId: ownerId,
		viewerUserId: String(input.user.mcpUser.userId),
		orgSlug: orgSlugFor(input.user),
		messageId: input.messageId,
		readableInboxIds: yield* legacy(
			'account-email-data.loadReadableEmailInboxIds',
			() =>
				loadReadableEmailInboxIds({
					env: input.env,
					request: input.user.request,
				}),
		),
	})
})

export const loadAccountEmailData = Effect.fn(
	'account-email-data.loadAccountEmailData',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	pathMessageId?: string
}): Effect.fn.Return<AccountEmailLoaderData, unknown> {
	const url = new URL(input.request.url, 'http://localhost')
	const { page, pageSize } = readPagination(url, {
		defaultPageSize,
		maxPageSize,
	})
	return yield* readAccountEmailData({
		env: input.env,
		user: input.user,
		page,
		pageSize,
		query: url.searchParams.get('q')?.trim() ?? '',
		view: readAccountEmailView(input.request.url),
		selectedMessageId: readAccountEmailSelectedMessageId(
			input.request.url,
			input.pathMessageId,
		),
	})
})

/** Mailbox reads use explicit filters and an already authorized owner context. */
export const readAccountEmailData = Effect.fn(
	'account-email-data.readAccountEmailData',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	page: number
	pageSize: number
	query: string
	view: AccountEmailLoaderData['view']
	selectedMessageId?: string | null
}): Effect.fn.Return<AccountEmailLoaderData, unknown> {
	yield* legacy('account-email-data.authorize', () =>
		authorize({ env: input.env, request: input.user.request }, 'email:read'),
	)
	const page = Math.max(1, Math.floor(input.page))
	const pageSize = Math.min(
		maxPageSize,
		Math.max(1, Math.floor(input.pageSize)),
	)
	const offset = (page - 1) * pageSize
	const query = input.query.trim()
	const view = input.view
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const emailVerified =
		input.user.emailVerified ||
		(yield* legacy('account-email-data.isAccountEmailVerified', () =>
			isAccountEmailVerified({
				db: input.env.APP_DB,
				email: input.user.email,
				stableUserId: input.user.mcpUser.userId,
			}),
		))

	if (
		!(yield* canReadAccountMailbox({
			db: input.env.APP_DB,
			ownerId: userId,
			emailVerified,
		}))
	) {
		return emptyVerifiedShell({
			user: input.user,
			env: input.env,
			page,
			pageSize,
			query,
			view,
			emailVerified: false,
		})
	}

	const selectedMessageId = input.selectedMessageId?.trim() || null
	const orgSlug = orgSlugFor(input.user)
	const readableInboxIds = yield* legacy(
		'account-email-data.loadReadableEmailInboxIds',
		() =>
			loadReadableEmailInboxIds({
				env: input.env,
				request: input.user.request,
			}),
	)
	const [listResult, inboxes, usage, selectedMessage, deliveryPause] =
		yield* Effect.all(
			[
				legacy('account-email-data.listOwnerEmailMessagesPage', () =>
					listOwnerEmailMessagesPage({
						env: input.env,
						ownerId: userId,
						query,
						view,
						inboxIds: readableInboxIds,
						pageSize,
						offset,
					}),
				),
				loadInboxes({ db: input.env.APP_DB, userId }).pipe(
					Effect.map((all) =>
						readableInboxIds
							? all.filter((inbox) => readableInboxIds.includes(inbox.id))
							: all,
					),
				),
				loadUsage({
					db: input.env.APP_DB,
					env: input.env,
					userId,
					email: entitlementEmailForOwner({ user: input.user.mcpUser }, userId),
				}),
				selectedMessageId
					? loadSelectedMessage({
							env: input.env,
							stableUserId: userId,
							viewerUserId: String(input.user.mcpUser.userId),
							orgSlug,
							messageId: selectedMessageId,
							readableInboxIds,
						})
					: Effect.succeed(null),
				legacy('account-email-data.loadOutboundDeliveryPause', () =>
					loadOutboundDeliveryPause({
						db: input.env.APP_DB,
						ownerId: userId,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
	const messages = yield* Effect.forEach(
		listResult.messages,
		Effect.fnUntraced(function* (message: EmailMessageRecord) {
			const sender = yield* classifyMessageSender({
				db: input.env.APP_DB,
				orgId: userId,
				message,
			})
			return {
				...messageToListItem(message),
				sender_classification: sender.sender_classification,
				sender_classification_reason: sender.sender_classification_reason,
			}
		}),
		{ concurrency: 'unbounded' },
	)

	return {
		ok: true,
		emailVerified: true,
		email: input.user.email,
		username: input.user.username,
		inboxAddress: resolveInboxAddress({
			env: input.env,
			orgSlug,
		}),
		verificationMessage: null,
		outboundDeliveryPausedAt: deliveryPause?.pausedAt ?? null,
		inboxes,
		messages,
		selectedMessage,
		usage,
		page,
		pageSize,
		total: listResult.total,
		query,
		view,
	}
})
