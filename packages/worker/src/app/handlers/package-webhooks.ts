import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	loadPackageWebhooksData,
	packageWebhookItemId,
	type WebhooksUser,
} from '#app/package-webhooks-data.ts'
import { isMcpCallerError, McpCallerError } from '#mcp/caller-error.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { operationResult } from '../operation-result.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import {
	deleteOrphanedWebhookEndpointForUser,
	isWebhookUrlMinted,
	mintWebhookUrlForUser,
	revealWebhookUrlForWebsite,
	rotateWebhookUrlForUser,
} from '#worker/webhooks/service.ts'
import type {
	PackageWebhookRevealedUrl,
	PackageWebhooksActionPayload,
} from '#universal/loader-data.ts'

const webhookActionIntents = ['mint', 'rotate', 'reveal'] as const

type WebhookActionIntent = (typeof webhookActionIntents)[number]

type AuthenticatedUser = WebhooksUser &
	Pick<
		NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>,
		'email' | 'request'
	>

/**
 * The package's webhooks as the signed-in person sees them, bound to the
 * `:username` org. Not found when they cannot read the package there;
 * forbidden when they can read it but lack Owner or Manage access, since the
 * URLs are credentials.
 */
const authorizePackageWebhooks = Effect.fn(
	'package-webhooks.authorizePackageWebhooks',
)(function* (
	request: Request,
	params: { username: string; kodyId: string },
	env: Env,
) {
	const user = yield* legacy(
		'package-webhooks.authorizePackageWebhooks.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		return { status: 401 as const, error: 'Unauthorized.' as const }
	}
	const notFound = { status: 404 as const, error: 'Package not found.' }
	const binding = yield* legacy(
		'package-webhooks.authorizePackageWebhooks.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(env.APP_DB, user.mcpUser.userId, params.username),
	)
	if (!binding) return notFound
	const savedPackage = yield* legacy(
		'package-webhooks.authorizePackageWebhooks.resolveSavedPackage',
		() =>
			resolveSavedPackage({
				db: env.APP_DB,
				userId: binding.org.id,
				packageIdOrKodyId: params.kodyId.trim(),
			}),
	)
	if (!savedPackage) return notFound
	const boundRequest = deriveRequestContext({
		user: user.mcpUser,
		source: { kind: 'session' },
		orgBinding: binding,
	})
	const access = yield* legacy(
		'package-webhooks.authorizePackageWebhooks.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env,
				request: boundRequest,
			}),
	)
	const resource = packageResource(savedPackage)
	if (!checkPermission(access, 'package:read', resource).allowed) {
		return notFound
	}
	if (!checkPermission(access, 'package:manage_access', resource).allowed) {
		return {
			status: 403 as const,
			error:
				'Only org Owners and people with Manage access on this package can see its webhooks.' as const,
		}
	}
	return {
		status: 200 as const,
		user: { ...user, request: boundRequest },
		packageKodyId: savedPackage.kodyId,
	}
})

export const readPackageWebhooksData = Effect.fn(
	'package-webhooks.readPackageWebhooksData',
)(function* (
	request: Request,
	params: { username: string; kodyId: string },
	env: Env,
) {
	const access = yield* authorizePackageWebhooks(request, params, env)
	if (access.status !== 200) return access
	return {
		status: 200 as const,
		data: yield* legacy(
			'package-webhooks.readPackageWebhooksData.loadPackageWebhooksData',
			() =>
				loadPackageWebhooksData({
					env,
					requestUrl: request.url,
					user: access.user,
					kodyId: access.packageKodyId,
				}),
		),
	}
})

type PackageWebhookInput = {
	request: Request
	params: { username: string; kodyId: string }
	env: Env
	webhookName: string
	endpointId?: string | null
	createInstance?: boolean
	instanceLabel?: string | null
}
export function mintPackageWebhook(input: PackageWebhookInput) {
	return changePackageWebhook(
		input,
		'mint',
		Effect.fnUntraced(function* (target) {
			if (
				!input.createInstance &&
				(yield* legacy(
					'package-webhooks.mintPackageWebhook.isWebhookUrlMinted',
					() => isWebhookUrlMinted(target),
				))
			)
				return yield* Effect.fail(
					new McpCallerError(
						'This webhook already has a URL. Rotate it to issue a new one, or mint another URL with a label.',
					),
				)
			const minted = yield* legacy(
				'package-webhooks.mintPackageWebhook.mintWebhookUrlForUser',
				() =>
					mintWebhookUrlForUser({
						...target,
						createInstance: input.createInstance === true,
						instanceLabel: input.instanceLabel?.trim() || null,
					}),
			)
			return {
				revealed: yield* revealForUi({
					...target,
					endpointId: minted.endpointId,
				}),
				approvalUrl: minted.approvalUrl,
			}
		}),
	)
}
export function rotatePackageWebhook(input: PackageWebhookInput) {
	return changePackageWebhook(
		input,
		'rotate',
		Effect.fnUntraced(function* (target) {
			const { approvalUrl, endpointId } = yield* legacy(
				'package-webhooks.rotatePackageWebhook.rotateWebhookUrlForUser',
				() => rotateWebhookUrlForUser(target),
			)
			return {
				revealed: yield* revealForUi({ ...target, endpointId }),
				approvalUrl,
			}
		}),
	)
}
export function revealPackageWebhook(input: PackageWebhookInput) {
	return changePackageWebhook(
		input,
		'reveal',
		Effect.fnUntraced(function* (target) {
			return {
				revealed: yield* revealForUi(target),
				approvalUrl: null,
			}
		}),
	)
}
/** Same access as the rest of this page: org Owners and package managers. */
export const removeOrphanedPackageWebhookEndpoint = Effect.fn(
	'package-webhooks.removeOrphanedPackageWebhookEndpoint',
)(function* (input: {
	request: Request
	params: { username: string; kodyId: string }
	env: Env
	endpointId: string
}) {
	const { request, params, env } = input
	const access = yield* authorizePackageWebhooks(request, params, env)
	if (access.status !== 200)
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	const { user, packageKodyId } = access
	const endpointId = input.endpointId.trim()
	const audit = (result: 'success' | 'failure', reason?: string) =>
		legacy(
			'package-webhooks.removeOrphanedPackageWebhookEndpoint.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'webhook_endpoint_delete',
					result,
					email: user.email,
					ip: getRequestIp(request) ?? undefined,
					path: new URL(request.url).pathname,
					reason: [
						`package=${packageKodyId}`,
						`endpoint=${endpointId}`,
						...(reason ? [reason] : []),
					].join(' '),
				}),
		)
	const failure = 'Unable to remove the webhook URL.'
	return yield* Effect.gen(function* () {
		const removed = yield* legacy(
			'package-webhooks.removeOrphanedPackageWebhookEndpoint.deleteOrphanedWebhookEndpointForUser',
			() =>
				deleteOrphanedWebhookEndpointForUser({
					env,
					request: user.request,
					baseUrl: getAppBaseUrl({ env, requestUrl: request.url }),
					userId: ownerIdFromCaller({
						request: user.request,
						user: user.mcpUser,
					}),
					kodyId: packageKodyId,
					endpointId,
				}),
		)
		yield* audit('success', `webhook=${removed.name}`)
		const payload: PackageWebhooksActionPayload = { ok: true }
		return operationResult(payload)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const detail = error instanceof Error ? error.message : failure
				yield* audit('failure', detail)
				if (isMcpCallerError(error)) {
					return operationResult({ ok: false as const, error: detail }, 400)
				}
				console.error('package webhook endpoint removal failed', {
					packageKodyId,
					endpointId,
					error,
				})
				return operationResult({ ok: false as const, error: failure }, 500)
			}),
		),
	)
})

function webhookTarget(
	env: Env,
	request: Request,
	user: AuthenticatedUser,
	packageKodyId: string,
	webhookName: string,
) {
	return {
		env,
		request: user.request,
		userId: ownerIdFromCaller({ request: user.request, user: user.mcpUser }),
		email: user.email,
		username: user.username,
		kodyId: packageKodyId,
		packageKodyId,
		webhookName,
		requestUrl: request.url,
		endpointId: null as string | null,
	}
}
const changePackageWebhook = Effect.fn('package-webhooks.changePackageWebhook')(
	function* (
		input: PackageWebhookInput,
		intent: WebhookActionIntent,
		apply: (target: ReturnType<typeof webhookTarget>) => Effect.Effect<
			{
				revealed: PackageWebhookRevealedUrl | null
				approvalUrl: string | null
			},
			unknown
		>,
	) {
		const { request, params, env } = input
		const access = yield* authorizePackageWebhooks(request, params, env)
		if (access.status !== 200)
			return operationResult(
				{ ok: false as const, error: access.error },
				access.status,
			)
		const { user, packageKodyId } = access

		const webhookName = input.webhookName.trim()
		if (!webhookName) {
			return operationResult(
				{ ok: false as const, error: 'webhookName is required.' as const },
				400,
			)
		}

		const audit = (result: 'success' | 'failure', reason?: string) =>
			Effect.forkDetach(
				legacy('package-webhooks.runWebhookAction.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: auditActionFor(intent),
						result,
						email: user.email,
						ip: getRequestIp(request) ?? undefined,
						path: new URL(request.url).pathname,
						reason: [
							`package=${packageKodyId}`,
							`webhook=${webhookName}`,
							...(input.endpointId ? [`endpoint=${input.endpointId}`] : []),
							...(input.createInstance ? ['createInstance'] : []),
							...(reason ? [reason] : []),
						].join(' '),
					}),
				),
				{ startImmediately: true },
			)

		return yield* Effect.gen(function* () {
			const { revealed, approvalUrl } = yield* apply({
				...webhookTarget(env, request, user, packageKodyId, webhookName),
				endpointId: input.endpointId?.trim() || null,
			})
			yield* audit('success')
			const payload: PackageWebhooksActionPayload = {
				ok: true,
				...(revealed ? { revealed } : {}),
				...(approvalUrl ? { approvalUrl } : {}),
			}
			return operationResult(payload)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					const detail =
						error instanceof Error ? error.message : failureMessageFor(intent)
					yield* audit('failure', detail)
					// Caller mistakes (undeclared webhook, not minted, legacy secret)
					// carry safe messages. Anything else is an infrastructure failure
					// whose text must not reach the browser.
					// Remove when: no webhook endpoint still signs with a named secret instead of package-owned HMAC.
					if (isMcpCallerError(error)) {
						return operationResult({ ok: false as const, error: detail }, 400)
					}
					console.error('package webhooks action failed', {
						intent,
						packageKodyId,
						webhookName,
						error,
					})
					return operationResult(
						{ ok: false as const, error: failureMessageFor(intent) },
						500,
					)
				}),
			),
		)
	},
)

const revealForUi = Effect.fn('package-webhooks.revealForUi')(
	function* (input: {
		env: Env
		userId: OwnerId
		email: string
		username: string
		packageKodyId: string
		webhookName: string
		requestUrl: string
		endpointId?: string | null
	}): Effect.fn.Return<PackageWebhookRevealedUrl, unknown> {
		const revealed = yield* legacy(
			'package-webhooks.revealForUi.revealWebhookUrlForWebsite',
			() =>
				revealWebhookUrlForWebsite({
					env: input.env,
					userId: input.userId,
					email: input.email,
					username: input.username,
					requestUrl: input.requestUrl,
					target: {
						kodyId: input.packageKodyId,
						webhookName: input.webhookName,
						endpointId: input.endpointId,
					},
				}),
		)
		return {
			id: packageWebhookItemId({
				packageKodyId: input.packageKodyId,
				name: input.webhookName,
				endpointId: revealed.endpointId,
			}),
			handle: revealed.handle,
			url: revealed.url,
		}
	},
)

function auditActionFor(intent: WebhookActionIntent) {
	switch (intent) {
		case 'mint':
			return 'webhook_url_mint'
		case 'rotate':
			return 'webhook_url_rotate'
		case 'reveal':
			return 'webhook_url_reveal'
		default: {
			const exhaustive: never = intent
			return String(exhaustive)
		}
	}
}

function failureMessageFor(intent: WebhookActionIntent) {
	switch (intent) {
		case 'mint':
			return 'Unable to mint the webhook URL.'
		case 'rotate':
			return 'Unable to rotate the webhook URL.'
		case 'reveal':
			return 'Unable to reveal the webhook URL.'
		default: {
			const exhaustive: never = intent
			return String(exhaustive)
		}
	}
}
