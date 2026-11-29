import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { BillingPageOrg } from '#app/account-billing-data.ts'
import { loadAccountUsageData } from '#app/account-usage-data.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { orgUsageCreditsPath, orgUsagePath } from '#universal/org-pages.ts'
import {
	applyCreditTopUpFromCheckoutSession,
	CreditTopUpError,
} from '#worker/billing/credit-top-ups.ts'
import { getOrgById, loadOrgBindingForSlug } from '#worker/orgs/repo.ts'

type OrgUsageAccess =
	| { ok: true; org: BillingPageOrg }
	| { ok: false; status: 403 | 404; error: string }

const creditsNoticeMessages: Record<string, string> = {
	added:
		'Credits added. Usage past your monthly include runs on them within a minute.',
}

const creditsErrorMessages: Record<string, string> = {
	topup_failed: 'We could not confirm that top-up. Refresh in a moment.',
	not_paid: 'That top-up has not been paid yet.',
	client_reference_mismatch: 'That top-up does not belong to your account.',
}

function readMessage(
	messages: Record<string, string>,
	code: string | null,
): string | undefined {
	return code && Object.hasOwn(messages, code) ? messages[code] : undefined
}

/**
 * The organization a `/@slug/-/usage...` request reads, when the person may
 * use `permission` there. Same bind + authorize path as org billing: a slug
 * the person cannot reach is a 404, never a silent fall back to their signup
 * organization.
 */
const resolveOrgUsageAccess = Effect.fn('org-usage.resolveOrgUsageAccess')(
	function* (input: {
		orgSlug: string
		env: Env
		user: AuthenticatedAppUser
		permission: Extract<OrgPermission, 'billing:read' | 'billing:write'>
	}): Effect.fn.Return<OrgUsageAccess, unknown> {
		const resolution = yield* legacy(
			'org-usage.resolveOrgUsageAccess.loadOrgBindingForSlug',
			() =>
				loadOrgBindingForSlug(
					input.env.APP_DB,
					input.user.mcpUser.userId,
					input.orgSlug,
				),
		)
		if (!resolution || resolution.org.id !== input.user.request.org.id) {
			return {
				ok: false as const,
				status: 404 as const,
				error: 'Organization unavailable.' as const,
			}
		}
		const slug = resolution.org.slug ?? input.user.username
		const outcome1 = yield* Effect.gen(function* () {
			yield* legacy('org-usage.resolveOrgUsageAccess.authorize', () =>
				authorize(
					{ env: input.env, request: input.user.request },
					input.permission,
				),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
					return {
						value: {
							ok: false as const,
							status: 403 as const,
							error: `Only owners and billing admins can view usage for @${slug}.`,
						},
					}
				}),
			),
		)
		if (outcome1) return outcome1.value
		const record = yield* legacy(
			'org-usage.resolveOrgUsageAccess.getOrgById',
			() => getOrgById(input.env.APP_DB, resolution.org.id),
		)
		if (!record) {
			return yield* Effect.fail(
				new Error(`Cannot load usage: missing org ${resolution.org.id}.`),
			)
		}
		return {
			ok: true as const,
			org: {
				id: resolution.org.id,
				slug: record.slug,
				displayName: record.display_name,
				personal:
					resolution.org.id === personalOrgIdForPerson(input.user.mcpUser),
			},
		}
	},
)

/** Foreground checkout completion, separate from reusable usage reads. */
export const completeOrgCreditTopUp = Effect.fn(
	'org-usage.completeOrgCreditTopUp',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	orgSlug: string
	sessionId: string
}) {
	const { env } = input
	const access = yield* resolveOrgUsageAccess({
		...input,
		permission: 'billing:read',
	})
	if (!access.ok)
		return {
			kind: 'denied' as const,
			status: access.status,
			error: access.error,
		}
	let query!: Record<string, string>
	yield* Effect.gen(function* () {
		yield* Effect.gen(function* () {
			const argument1 = new Date(yield* Clock.currentTimeMillis)
			return yield* legacy(
				'org-usage.completeOrgCreditTopUp.applyCreditTopUpFromCheckoutSession',
				() =>
					applyCreditTopUpFromCheckoutSession({
						env,
						sessionId: input.sessionId.trim(),
						expectedOrgId: access.org.id,
						now: argument1,
					}),
			)
		})
		query = { credits: 'added' }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const code =
					error instanceof CreditTopUpError ? error.code : 'topup_failed'
				console.error('credit_top_up_confirm_failed', { code })
				query = {
					error: readMessage(creditsErrorMessages, code)
						? code
						: 'topup_failed',
				}
			}),
		),
	)
	const target = new URL(
		orgUsageCreditsPath(access.org.slug),
		'https://kody.local',
	)
	target.search = new URLSearchParams(query).toString()
	return {
		kind: 'redirect' as const,
		href: target.pathname + target.search + target.hash,
	}
})

export const loadOrgUsagePageResult = Effect.fn(
	'org-usage.loadOrgUsagePageResult',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	orgSlug: string
	credits: string | null
	error: string | null
	topup: string | null
	sessionId: string | null
}) {
	const { env, user } = input
	const access = yield* resolveOrgUsageAccess({
		...input,
		permission: 'billing:read',
	})
	if (!access.ok)
		return {
			kind: 'denied' as const,
			status: access.status,
			error: access.error,
		}
	const payload = yield* legacy(
		'org-usage.loadOrgUsagePageResult.loadAccountUsageData',
		() =>
			loadAccountUsageData({
				env,
				userId: user.userId,
				org: access.org,
				notice: readMessage(creditsNoticeMessages, input.credits),
				error: readMessage(creditsErrorMessages, input.error),
			}),
	)
	if (!payload)
		return {
			kind: 'denied' as const,
			status: 404 as const,
			error: 'Not found' as const,
		}
	return { kind: 'data' as const, payload }
})

/**
 * Personal-org usage URL for legacy `/account/usage` and `/account/credits`.
 * Remove when: legacy `/account/usage` and `/account/credits` links get no traffic.
 */
export function personalOrgUsageRedirectUrl(input: {
	requestUrl: string
	slug: string
	/** When true, land on the Credits section (`#credits`). */
	credits?: boolean
}): string {
	const target = new URL(
		input.credits ? orgUsageCreditsPath(input.slug) : orgUsagePath(input.slug),
		input.requestUrl,
	)
	target.search = new URL(input.requestUrl).search
	return target.toString()
}
