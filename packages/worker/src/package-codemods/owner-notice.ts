// effect-migration: blocked admin-package-codemod-owner-notice must run the notice Effect during integration
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, kv, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import {
	renderTransactionalEmail,
	type RenderedEmail,
} from '#app/email/template.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	getPackageCodemodRunById,
	listPackageCodemodRunItems,
	type PackageCodemodRunItemRecord,
} from './ledger.ts'

/**
 * Owner notice before a breaking gateway or credential rule change: email the
 * owners of every package a codemod scan flagged, once per notice and
 * recipient, naming each affected package, what breaks, and how to fix it.
 */

export const packageOwnerNoticeKvKeyPrefix = 'package-owner-notice:v1'
export const packageOwnerNoticeClaimTtlSeconds = 180 * 24 * 60 * 60
export const packageOwnerNoticeDefaultLimit = 20
export const packageOwnerNoticeMaxLimit = 50
export const packageOwnerNoticeIdPattern = /^[a-z0-9][a-z0-9-]{2,79}$/
/** Ledger rows read per notice step; a fleet scan is far below this. */
const maxRunItemsRead = 10_000
const runItemsPageSize = 200
const maxPackagesListed = 25

export function packageOwnerNoticeKvKey(input: {
	noticeId: string
	ownerId: string
	recipientUserId: string
}) {
	return `${packageOwnerNoticeKvKeyPrefix}:${input.noticeId}:${input.ownerId}:${input.recipientUserId}`
}

export type PackageOwnerNoticeStatus =
	| 'would_send'
	| 'sent'
	| 'already_sent'
	| 'no_recipients'
	| 'send_failed'
	/**
	 * Delivered to someone whose claim write failed, so a re-run may email them
	 * again. Reported ahead of `send_failed` when both happen for one owner.
	 */
	| 'claim_failed'

export type PackageOwnerNoticePackage = {
	packageId: string
	kodyId: string
	findings: Array<string>
}

export type PackageOwnerNoticeOwner = {
	ownerId: string
	status: PackageOwnerNoticeStatus
	recipientCount: number
	packages: Array<PackageOwnerNoticePackage>
}

export type PackageOwnerNoticeResult = {
	runId: string
	codemodId: string
	noticeId: string
	dryRun: boolean
	owners: Array<PackageOwnerNoticeOwner>
	summary: Partial<Record<PackageOwnerNoticeStatus, number>>
	/** Rendered email for the first owner on this page (dry run only). */
	preview: { subject: string; text: string } | null
	nextCursor: string | null
}

export type PackageOwnerNoticeContent = {
	subject: string
	/** What stops working, and for which requests. */
	whatBreaks: string
	/** The change the owner makes to their package. */
	howToFix: string
	/** When the rule starts being enforced, in words (for example "June 1, 2027"). */
	effectiveAt: string
}

export class PackageOwnerNoticeError extends Error {}

export type PackageOwnerNoticeRecipient = {
	userId: string
	email: string
	/** Display name, else username, for the greeting. */
	name: string
}
type Recipient = PackageOwnerNoticeRecipient

/**
 * Owners of the owning org with a verified address. A personal org has no
 * membership rows, so its owner is the user whose stable id is the org id.
 */
const loadOwnerRecipients = Effect.fn('owner-notice.loadOwnerRecipients')(
	function* (
		db: D1Database,
		ownerId: string,
	): Effect.fn.Return<Array<Recipient>, unknown> {
		const { results: memberships } = yield* d1(
			'owner-notice.loadOwnerRecipients.all',
			() =>
				db
					.prepare(
						`SELECT user_id
			 FROM org_memberships
			 WHERE org_id = ?
			   AND role = 'owner'
			   AND deleted_at IS NULL`,
					)
					.bind(ownerId)
					.all<{ user_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		const userIds =
			memberships.length > 0 ? memberships.map((row) => row.user_id) : [ownerId]
		const placeholders = userIds.map(() => '?').join(', ')
		const { results } = yield* d1('owner-notice.loadOwnerRecipients.all', () =>
			db
				.prepare(
					`SELECT stable_user_id AS user_id, email, display_name, username
			 FROM users
			 WHERE stable_user_id IN (${placeholders})
			   AND deleting_at IS NULL
			   AND email_verified_at IS NOT NULL
			   AND email IS NOT NULL
			   AND TRIM(email) != ''${andLiveDeletedAtSql()}`,
				)
				.bind(...userIds)
				.all<{
					user_id: string
					email: string
					display_name: string | null
					username: string | null
				}>(),
		).pipe(Effect.mapError(outboundCause))
		return results.map((row) => ({
			userId: row.user_id,
			email: row.email.trim(),
			name: row.display_name?.trim() || row.username?.trim() || '',
		}))
	},
)

const loadFlaggedPackagesByOwner = Effect.fn(
	'owner-notice.loadFlaggedPackagesByOwner',
)(function* (input: {
	db: D1Database
	runId: string
	findingMessages: ReadonlySet<string> | null
}) {
	const byOwner = new Map<string, Array<PackageOwnerNoticePackage>>()
	let afterId: string | null = null
	let read = 0
	while (read <= maxRunItemsRead) {
		const items: Array<PackageCodemodRunItemRecord> =
			yield* listPackageCodemodRunItems(input.db, {
				runId: input.runId,
				afterId,
				limit: runItemsPageSize,
			})
		if (items.length === 0) break
		read += items.length
		afterId = items.at(-1)!.id
		for (const item of items) {
			const findings = item.findings
				.map((finding) => finding.message)
				.filter(
					(message) =>
						input.findingMessages == null || input.findingMessages.has(message),
				)
			if (findings.length === 0) continue
			const packages = byOwner.get(item.userId) ?? []
			packages.push({
				packageId: item.packageId,
				kodyId: item.kodyId,
				findings: [...new Set(findings)],
			})
			byOwner.set(item.userId, packages)
		}
		if (items.length < runItemsPageSize) break
	}
	if (read > maxRunItemsRead) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				`Run has more than ${maxRunItemsRead} items; filter the scan before sending a notice.`,
			),
		)
	}
	return byOwner
})

export function buildPackageOwnerNoticeEmail(input: {
	appBaseUrl: string
	content: PackageOwnerNoticeContent
	packages: Array<PackageOwnerNoticePackage>
}) {
	const shown = input.packages.slice(0, maxPackagesListed)
	const hidden = input.packages.length - shown.length
	const packageLines = shown.map((pkg) => {
		const url = new URL(
			`/account/packages/${encodeURIComponent(pkg.packageId)}`,
			input.appBaseUrl,
		).toString()
		return `${pkg.kodyId} (${url}): ${pkg.findings.join(' ')}`
	})
	const effectiveAt = input.content.effectiveAt.trim()
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: input.content.subject,
		preheader:
			input.packages.length === 1
				? `${input.packages[0]!.kodyId} needs a change before a Kody platform rule takes effect.`
				: `${input.packages.length} of your packages need a change before a Kody platform rule takes effect.`,
		heading: input.content.subject,
		body: [
			input.content.whatBreaks,
			...(effectiveAt ? [`This takes effect ${effectiveAt}.`] : []),
			input.packages.length === 1
				? 'Your affected package:'
				: 'Your affected packages:',
			...packageLines,
			...(hidden > 0 ? [`And ${hidden} more.`] : []),
			`How to fix it: ${input.content.howToFix}`,
		],
		action: {
			label: 'Review your packages',
			url: new URL('/account/packages', input.appBaseUrl).toString(),
		},
		footnote:
			"You're receiving this because you own a Kody package that an upcoming platform change affects.",
	})
}

export const runPackageOwnerNotice = Effect.fn(
	'owner-notice.runPackageOwnerNotice',
)(function* (input: {
	env: Env
	runId: string
	noticeId: string
	content: PackageOwnerNoticeContent
	findingMessages?: Array<string> | null
	dryRun: boolean
	cursor?: string | null
	limit?: number | null
}): Effect.fn.Return<PackageOwnerNoticeResult, unknown> {
	if (!packageOwnerNoticeIdPattern.test(input.noticeId)) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				'noticeId must be 3-80 lowercase letters, digits, or dashes (for example "2026-10-body-placeholders").',
			),
		)
	}
	const run = yield* getPackageCodemodRunById(input.env.APP_DB, input.runId)
	if (!run) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(`Codemod run ${input.runId} not found.`),
		)
	}
	if (run.mode !== 'scan') {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				`Codemod run ${run.id} has mode "${run.mode}". Send a notice from a scan run (adminPackageCodemodScan).`,
			),
		)
	}
	if (!input.dryRun && run.status !== 'completed') {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				`Codemod run ${run.id} is ${run.status}. Send a notice only from a completed scan; a dry run can preview a scan in progress.`,
			),
		)
	}
	if (!input.content.effectiveAt.trim()) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				'effectiveAt is required so owners know when the rule takes effect.',
			),
		)
	}
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!emailConfig) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				'Transactional email is not configured, so no notice can be rendered or sent.',
			),
		)
	}
	if (!input.dryRun && !kv) {
		return yield* Effect.fail(
			new PackageOwnerNoticeError(
				'BUNDLE_ARTIFACTS_KV is required to claim notices so owners are emailed once.',
			),
		)
	}

	const byOwner = yield* loadFlaggedPackagesByOwner({
		db: input.env.APP_DB,
		runId: run.id,
		findingMessages:
			input.findingMessages == null ? null : new Set(input.findingMessages),
	})
	const limit = Math.min(
		Math.max(input.limit ?? packageOwnerNoticeDefaultLimit, 1),
		packageOwnerNoticeMaxLimit,
	)
	const remaining = [...byOwner.keys()]
		.sort()
		.filter((ownerId) => !input.cursor || ownerId > input.cursor)
	const page = remaining.slice(0, limit)

	const owners: Array<PackageOwnerNoticeOwner> = []
	const summary: Partial<Record<PackageOwnerNoticeStatus, number>> = {}
	let preview: PackageOwnerNoticeResult['preview'] = null
	for (const ownerId of page) {
		const packages = byOwner.get(ownerId)!
		const status = yield* noticeOneOwner({
			env: input.env,
			kv,
			emailConfig,
			noticeId: input.noticeId,
			ownerId,
			buildEmail: () =>
				buildPackageOwnerNoticeEmail({
					appBaseUrl: emailConfig.appBaseUrl,
					content: input.content,
					packages,
				}),
			dryRun: input.dryRun,
			onPreview: (email) => {
				preview ??= { subject: email.subject, text: email.text }
			},
		})
		owners.push({ ownerId, packages, ...status })
		summary[status.status] = (summary[status.status] ?? 0) + 1
	}

	return {
		runId: run.id,
		codemodId: run.codemodId,
		noticeId: input.noticeId,
		dryRun: input.dryRun,
		owners,
		summary,
		preview,
		nextCursor: remaining.length > page.length ? (page.at(-1) ?? null) : null,
	}
})

/**
 * Claims are per recipient and written after that recipient's send succeeds,
 * so a re-run skips delivered recipients and retries failed ones. KV has no
 * atomic claim, so run one notice from one place at a time.
 */
export const noticeOneOwner = Effect.fn('owner-notice.noticeOneOwner')(
	function* (input: {
		env: Env
		kv: KVNamespace | undefined
		emailConfig: { appBaseUrl: string; fromEmail: string }
		noticeId: string
		ownerId: string
		buildEmail: (recipient: PackageOwnerNoticeRecipient) => RenderedEmail
		dryRun: boolean
		onPreview: (email: { subject: string; text: string }) => void
	}): Effect.fn.Return<
		{ status: PackageOwnerNoticeStatus; recipientCount: number },
		unknown
	> {
		const recipients = yield* loadOwnerRecipients(
			input.env.APP_DB,
			input.ownerId,
		)
		if (recipients.length === 0) {
			return { status: 'no_recipients', recipientCount: 0 }
		}
		const pending: Array<Recipient & { key: string }> = []
		for (const recipient of recipients) {
			const key = packageOwnerNoticeKvKey({
				noticeId: input.noticeId,
				ownerId: input.ownerId,
				recipientUserId: recipient.userId,
			})
			const binding = input.kv
			if (
				binding &&
				(yield* kv('owner-notice.noticeOneOwner.get', () =>
					binding.get(key),
				).pipe(Effect.mapError(outboundCause)))
			)
				continue
			pending.push({ ...recipient, key })
		}
		if (pending.length === 0) {
			return { status: 'already_sent', recipientCount: 0 }
		}
		if (input.dryRun) {
			input.onPreview(input.buildEmail(pending[0]!))
			return { status: 'would_send', recipientCount: pending.length }
		}

		let delivered = 0
		let claimFailures = 0
		for (const recipient of pending) {
			const email = input.buildEmail(recipient)
			const outcome1 = yield* Effect.gen(function* () {
				const result = yield* legacy('sendGatedTransactionalEmail', () =>
					sendGatedTransactionalEmail({
						db: input.env.APP_DB,
						config: {
							accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
							apiToken: input.env.CLOUDFLARE_API_TOKEN,
						},
						category: 'essential',
						kind: 'package_owner_notice',
						message: {
							to: recipient.email,
							from: input.emailConfig.fromEmail,
							subject: email.subject,
							html: email.html,
							text: email.text,
						},
					}),
				)
				if (!result.ok) {
					console.warn('package-owner-notice-send-skipped', {
						noticeId: input.noticeId,
						ownerId: input.ownerId,
						reason: result.error ?? 'unconfigured',
					})
					return { kind: 'continue' as const }
				}
				delivered += 1
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.warn('package-owner-notice-send-failed', {
							noticeId: input.noticeId,
							ownerId: input.ownerId,
							error,
						})
						return { kind: 'continue' as const }
					}),
				),
			)
			if (outcome1?.kind === 'continue') continue
			yield* Effect.gen(function* () {
				yield* Effect.gen(function* () {
					const now = yield* Clock.currentTimeMillis
					return yield* kv('owner-notice.noticeOneOwner.put', () =>
						input.kv?.put(recipient.key, String(now), {
							expirationTtl: packageOwnerNoticeClaimTtlSeconds,
						}),
					).pipe(Effect.mapError(outboundCause))
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						claimFailures += 1
						console.warn('package-owner-notice-claim-failed', {
							noticeId: input.noticeId,
							ownerId: input.ownerId,
							error,
						})
					}),
				),
			)
		}
		return {
			status:
				claimFailures > 0
					? 'claim_failed'
					: delivered < pending.length
						? 'send_failed'
						: 'sent',
			recipientCount: delivered,
		}
	},
)
