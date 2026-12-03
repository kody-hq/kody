/**
 * Gate for platform transactional mail (kody@ / system domain).
 *
 * - Essential mail checks recipient suppression, including prior hard
 *   bounces for password resets, and per-recipient cooldown. The send also
 *   honors preferences for kinds with optional email.
 * - Holdable mail adds a hold when the recipient's MX provider is rejecting
 *   kody.codes, based on delivery events with static seed rows as a fallback.
 */

import { sendCloudflareEmail } from '#app/email/cloudflare-email.ts'
import type { OutboundEmail } from '@kody-internal/shared/outbound-email.ts'
import {
	assertEmailRecipientSendable,
	emailRecipientCooldownBlockedMessage,
} from './recipient-cooldown.ts'
import {
	emailProviderHoldMessage,
	findActiveRejectingProviderForRecipient,
} from './rejecting-providers.ts'
import {
	loadRecipientSuppression,
	recipientSuppressedMessage,
} from './recipient-suppression.ts'
import { recordSystemEmailSends } from './system-email-sends.ts'
import {
	emailKindNotificationKinds,
	isOptionalNotificationCell,
	notificationCellDefault,
	type NotificationKind,
} from '#universal/notification-catalog.ts'
import {
	findNotificationRecipientUserId,
	readNotificationCell,
} from '#worker/notifications/preferences.ts'
import {
	deliverBrowserNotification,
	type BrowserPushEnv,
} from '#worker/push/deliver.ts'
import {
	transactionalPasswordResetConfirmedKind,
	transactionalPasswordResetKind,
} from './verification-delivery.ts'

export const transactionalEmailCategories = ['essential', 'holdable'] as const
export type TransactionalEmailCategory =
	(typeof transactionalEmailCategories)[number]

export const essentialTransactionalEmailKinds = [
	'email_verification',
	'founder_welcome',
	'email_change',
	'email_changed',
	'account_device_sign_in',
	'email_destination_verification',
	'email_claim_release',
	'password_reset',
	'password_reset_confirmed',
	'billing_success',
	'payment_failed',
	'past_due',
	'credits_auto_refilled',
	'credits_monthly_cap',
	'credits_low_balance',
	'org_billing',
	'org_budget_hit',
	'platform_feedback_acknowledgement',
	'platform_feedback_outcome',
	'package_owner_notice',
	'guest_claim_code',
	'guest_claim_merged',
] as const

export const holdableTransactionalEmailKinds = [
	'connect_agent',
	'advocate_referral',
	'keep_package',
	'second_agent',
	'cooling_home',
	'entitlement_warning',
	'error_rate',
	'package_owner_error_spike',
	'job_auto_disabled',
	'custom_domain_status',
	'publish_held_for_approval',
	'machine_access_warning',
	'machine_misconfigured',
	'machine_open_shell',
] as const

export type EssentialTransactionalEmailKind =
	(typeof essentialTransactionalEmailKinds)[number]
export type HoldableTransactionalEmailKind =
	(typeof holdableTransactionalEmailKinds)[number]
export type TransactionalEmailKind =
	| EssentialTransactionalEmailKind
	| HoldableTransactionalEmailKind

const essentialKindSet = new Set<string>(essentialTransactionalEmailKinds)
const holdableKindSet = new Set<string>(holdableTransactionalEmailKinds)

export function categoryForTransactionalEmailKind(
	kind: string,
): TransactionalEmailCategory {
	if (essentialKindSet.has(kind)) return 'essential'
	if (holdableKindSet.has(kind)) return 'holdable'
	// Unknown kinds fail closed as holdable so a new campaign cannot bypass
	// the provider hold by accident.
	return 'holdable'
}

export type TransactionalSendHoldCode =
	| 'recipient_cooldown'
	| 'provider_hold'
	| 'recipient_hard_bounce'
	| 'recipient_suppressed'
	| 'notification_preference_off'
	| 'notification_preference_unavailable'

export type TransactionalSendGateResult =
	| { allowed: true }
	| {
			allowed: false
			code: TransactionalSendHoldCode
			message: string
			providerKey?: string
			cooldownUntil?: string
	  }

function isPasswordResetKind(kind: string | undefined) {
	return (
		kind === transactionalPasswordResetKind ||
		kind === transactionalPasswordResetConfirmedKind
	)
}

export async function gateTransactionalSend(input: {
	db: D1Database
	recipient: string
	category: TransactionalEmailCategory
	kind?: string
	now?: Date
	fetchImpl?: typeof fetch
}): Promise<TransactionalSendGateResult> {
	// Fail open when policy tables are missing or the lookup errors: a broken
	// gate must not take down essential or holdable transactional mail.
	try {
		const suppression = await loadRecipientSuppression({
			db: input.db,
			recipient: input.recipient,
		})
		if (suppression?.scope === 'all') {
			return {
				allowed: false,
				code: 'recipient_suppressed',
				message: recipientSuppressedMessage,
			}
		}
		// Signup verification reads the same row through the verification
		// send block (verification-email-cap.ts), which returns its own 409.
		if (
			suppression?.scope === 'verification' &&
			isPasswordResetKind(input.kind)
		) {
			return {
				allowed: false,
				code: 'recipient_hard_bounce',
				message:
					'Password reset email was not sent because this address previously hard-bounced.',
			}
		}

		const cooldown = await assertEmailRecipientSendable({
			db: input.db,
			recipient: input.recipient,
			now: input.now,
		})
		if (!cooldown.ok) {
			return {
				allowed: false,
				code: 'recipient_cooldown',
				message: cooldown.message,
				cooldownUntil: cooldown.cooldownUntil,
			}
		}

		if (input.category === 'essential') {
			return { allowed: true }
		}

		const rejectingProvider = await findActiveRejectingProviderForRecipient({
			db: input.db,
			recipient: input.recipient,
			now: input.now,
			fetchImpl: input.fetchImpl,
		})
		if (rejectingProvider) {
			return {
				allowed: false,
				code: 'provider_hold',
				message: emailProviderHoldMessage,
				providerKey: rejectingProvider,
			}
		}
		return { allowed: true }
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		// Pre-migration schemas, stripped test doubles, and missing `.first`
		// stubs must not take down mail. Unexpected errors still warn.
		if (
			error instanceof TypeError ||
			/no such table/i.test(message) ||
			/\.first is not a function/i.test(message)
		) {
			return { allowed: true }
		}
		console.warn('transactional-send-gate-failed', error)
		return { allowed: true }
	}
}

type CloudflareConfig = {
	accountId?: string
	apiBaseUrl?: string
	apiToken?: string
}

/** True when the send was skipped only because every recipient turned this email off. */
export function skippedByNotificationPreference(
	result: GatedTransactionalSendResult,
) {
	return 'code' in result && result.code === 'notification_preference_off'
}

export type GatedTransactionalSendResult =
	| Awaited<ReturnType<typeof sendCloudflareEmail>>
	| {
			ok: false
			skipped: true
			hold: true
			error: string
			code: TransactionalSendHoldCode
			providerKey?: string
			cooldownUntil?: string
	  }

/**
 * Send through Cloudflare after gating recipients and applying their
 * notification preferences. A recipient hold skips the entire message.
 * Hold and cooldown outcomes return `{ ok: false, skipped: true }` rather
 * than throw, so callers can handle them as non-throwing send failures.
 */
export async function sendGatedTransactionalEmail(input: {
	db: D1Database
	config: CloudflareConfig
	category: TransactionalEmailCategory
	kind: string
	message: Omit<
		OutboundEmail,
		'replyTo' | 'headers' | 'attachments' | 'fromName'
	> &
		Partial<
			Pick<OutboundEmail, 'replyTo' | 'headers' | 'attachments' | 'fromName'>
		>
	now?: Date
	fetchImpl?: typeof fetch
	/**
	 * Bindings for web push. Pass them for every kind that offers the Browser
	 * channel so a recipient with Browser on also gets a push.
	 */
	notificationEnv?: BrowserPushEnv
	/** Path opened when the browser notification is clicked. */
	notificationUrl?: string
}): Promise<GatedTransactionalSendResult> {
	const allRecipients = (
		Array.isArray(input.message.to) ? input.message.to : [input.message.to]
	).filter(Boolean)
	if (allRecipients.length === 0) {
		return {
			ok: false,
			error: 'Transactional email requires a recipient.',
		}
	}

	for (const recipient of allRecipients) {
		const gate = await gateTransactionalSend({
			db: input.db,
			recipient,
			category: input.category,
			kind: input.kind,
			now: input.now,
			fetchImpl: input.fetchImpl,
		})
		if (gate.allowed) continue
		console.info('transactional-email-held', {
			kind: input.kind,
			code: gate.code,
			providerKey: gate.providerKey ?? null,
		})
		return {
			ok: false,
			skipped: true,
			hold: true,
			error: gate.message,
			code: gate.code,
			providerKey: gate.providerKey,
			cooldownUntil: gate.cooldownUntil,
		}
	}

	const preferenceKind = notificationKindForEmail(input.kind)
	const { recipients, unchecked } = preferenceKind
		? await applyNotificationPreferences({
				...input,
				kind: preferenceKind,
				recipients: allRecipients,
			})
		: { recipients: allRecipients, unchecked: false }
	if (recipients.length === 0 && unchecked) {
		console.info('transactional-email-held', {
			kind: input.kind,
			code: 'notification_preference_unavailable',
		})
		return {
			ok: false,
			skipped: true,
			hold: true,
			error:
				'The recipient notification settings could not be read, so this email waits for a later send.',
			code: 'notification_preference_unavailable',
		}
	}
	if (recipients.length === 0) {
		console.info('transactional-email-held', {
			kind: input.kind,
			code: 'notification_preference_off',
		})
		return {
			ok: false,
			skipped: true,
			hold: true,
			error: 'The recipient turned this email off in notification settings.',
			code: 'notification_preference_off',
		}
	}

	const result = await sendCloudflareEmail(input.config, {
		...input.message,
		to: Array.isArray(input.message.to) ? recipients : recipients[0]!,
	})
	if (result.ok) {
		await recordSystemEmailSends({
			db: input.db,
			providerMessageId: result.messageId,
			recipients,
			sender: input.message.from,
			kind: input.kind,
			now: input.now,
		})
	}
	return result
}

function notificationKindForEmail(kind: string): NotificationKind | null {
	const mapped = (emailKindNotificationKinds as Record<string, string>)[kind]
	return mapped && mapped !== 'required' ? (mapped as NotificationKind) : null
}

/**
 * Drops recipients whose account turned this kind's email off, and sends
 * web push to the accounts with its Browser channel on. Locked email skips
 * the lookup; an address with no account gets the catalog default. An
 * optional email whose account or choice cannot be read is dropped and
 * reported as `unchecked`, so callers retry it instead of treating it as off.
 */
async function applyNotificationPreferences(input: {
	db: D1Database
	kind: NotificationKind
	recipients: Array<string>
	message: { subject: string }
	notificationEnv?: BrowserPushEnv
	notificationUrl?: string
	fetchImpl?: typeof fetch
}): Promise<{ recipients: Array<string>; unchecked: boolean }> {
	const emailOptional = isOptionalNotificationCell(input.kind, 'email')
	const browserOffered = notificationCellDefault(input.kind, 'browser') !== 'na'
	const pushEnv = browserOffered ? input.notificationEnv : undefined
	if (!emailOptional && !pushEnv)
		return { recipients: input.recipients, unchecked: false }
	const kept: Array<string> = []
	let unchecked = false
	for (const recipient of input.recipients) {
		let userId: string | null = null
		try {
			userId = await findNotificationRecipientUserId(input.db, recipient)
		} catch (error) {
			// Without the account, its choice is unknown: locked email still
			// sends, optional email waits for the next send.
			console.warn('notification-recipient-lookup-failed', error)
			if (emailOptional) unchecked = true
			else kept.push(recipient)
			continue
		}
		if (pushEnv && userId) {
			await deliverBrowserNotification(pushEnv, {
				userId,
				kind: input.kind,
				title: 'Kody',
				body: input.message.subject,
				url: input.notificationUrl,
				fetchImpl: input.fetchImpl,
			})
		}
		if (!emailOptional) {
			kept.push(recipient)
			continue
		}
		if (!userId) {
			if (notificationCellDefault(input.kind, 'email') === 'on')
				kept.push(recipient)
			continue
		}
		try {
			const emailOn = await readNotificationCell(input.db, {
				userId,
				kind: input.kind,
				channel: 'email',
			})
			if (emailOn) kept.push(recipient)
		} catch (error) {
			console.warn('notification-preference-read-failed', error)
			unchecked = true
		}
	}
	return { recipients: kept, unchecked }
}

export { emailProviderHoldMessage, emailRecipientCooldownBlockedMessage }
