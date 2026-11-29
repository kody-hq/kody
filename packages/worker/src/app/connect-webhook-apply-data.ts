import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	AuthorizationError,
	authorizePackageWrite,
} from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import type { ConnectWebhookApplyLoaderData } from '#universal/loader-data.ts'
import {
	approveWebhookApplyDestination,
	loadWebhookApplyDestinationApprovalView,
	rejectWebhookApplyDestination,
} from '#worker/webhooks/apply-destination-approval.ts'
import { parseWebhookUrlHandle } from '#worker/webhooks/handle.ts'

function callerOwnerId(user: AuthenticatedAppUser) {
	return ownerIdFromCaller({ request: user.request, user: user.mcpUser })
}

/**
 * Loads the destination behind an approval link and checks the caller may
 * decide it: approving lets `webhookUrlApply` send the webhook URL there, so
 * it needs Write on the webhook's package, like `webhookUrlApply` itself.
 */
const loadAuthorizedApprovalView = Effect.fn(
	'connect-webhook-apply-data.loadAuthorizedApprovalView',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	handle: string
	fingerprint: string
}): Effect.fn.Return<
	| {
			ok: true
			view: NonNullable<
				Awaited<ReturnType<typeof loadWebhookApplyDestinationApprovalView>>
			>
	  }
	| { ok: false; error: string },
	unknown
> {
	const ownerId = callerOwnerId(input.user)
	const view = yield* legacy(
		'connect-webhook-apply-data.loadWebhookApplyDestinationApprovalView',
		() =>
			loadWebhookApplyDestinationApprovalView({
				db: input.env.APP_DB,
				userId: ownerId,
				handle: input.handle,
				fingerprint: input.fingerprint,
			}),
	)
	if (!view) {
		return {
			ok: false,
			error:
				'No pending or approved webhook apply destination matches this link.',
		}
	}
	const attempt = yield* Effect.gen(function* () {
		yield* legacy('connect-webhook-apply-data.authorizePackageWrite', () =>
			authorizePackageWrite(
				{ env: input.env, request: input.user.request },
				{ id: view.packageId, userId: ownerId, label: view.packageName },
			),
		)

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (
					error instanceof AuthorizationError &&
					error.code === 'missing_permission' &&
					error.permission === 'package:write'
				) {
					return {
						kind: 'return',
						value: { ok: false, error: error.message },
					} as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt.kind === 'return') return attempt.value

	return { ok: true, view }
})

export const loadConnectWebhookApplyData = Effect.fn(
	'connect-webhook-apply-data.loadConnectWebhookApplyData',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	handle: string | null
	fingerprint: string | null
}): Effect.fn.Return<ConnectWebhookApplyLoaderData, unknown> {
	const { handle, fingerprint } = input
	if (!handle || !fingerprint) {
		return {
			ok: false,
			error: 'This approval link is missing handle or fingerprint.',
			handle,
			fingerprint,
		}
	}

	const authorized = yield* loadAuthorizedApprovalView({
		env: input.env,
		user: input.user,
		handle,
		fingerprint,
	})
	if (!authorized.ok) {
		return { ok: false, error: authorized.error, handle, fingerprint }
	}
	const { view } = authorized

	return {
		ok: true,
		handle: view.handle,
		fingerprint: view.fingerprint,
		packageId: view.packageId,
		packageKodyId: view.packageKodyId,
		packageName: view.packageName,
		webhookName: view.webhookName,
		destination: view.destination,
		alreadyGranted: view.alreadyGranted,
	}
})

export const approveConnectWebhookApply = Effect.fn(
	'connect-webhook-apply-data.approveConnectWebhookApply',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	handle: string
	fingerprint: string
}): Effect.fn.Return<ConnectWebhookApplyLoaderData, unknown> {
	const endpointId = parseWebhookUrlHandle(input.handle)
	if (!endpointId) {
		return {
			ok: false,
			error: 'Invalid webhook handle.',
			handle: input.handle,
			fingerprint: input.fingerprint,
		}
	}
	const authorized = yield* loadAuthorizedApprovalView(input)
	if (!authorized.ok) {
		return {
			ok: false,
			error: authorized.error,
			handle: input.handle,
			fingerprint: input.fingerprint,
		}
	}
	yield* legacy(
		'connect-webhook-apply-data.approveWebhookApplyDestination',
		() =>
			approveWebhookApplyDestination({
				db: input.env.APP_DB,
				userId: callerOwnerId(input.user),
				endpointId,
				fingerprint: input.fingerprint,
			}),
	)
	return yield* loadConnectWebhookApplyData({
		env: input.env,
		user: input.user,
		handle: input.handle,
		fingerprint: input.fingerprint,
	})
})

export const rejectConnectWebhookApply = Effect.fn(
	'connect-webhook-apply-data.rejectConnectWebhookApply',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	handle: string
	fingerprint: string
}): Effect.fn.Return<ConnectWebhookApplyLoaderData, unknown> {
	const endpointId = parseWebhookUrlHandle(input.handle)
	if (!endpointId) {
		return {
			ok: false,
			error: 'Invalid webhook handle.',
			handle: input.handle,
			fingerprint: input.fingerprint,
		}
	}
	const authorized = yield* loadAuthorizedApprovalView(input)
	if (!authorized.ok) {
		return {
			ok: false,
			error: authorized.error,
			handle: input.handle,
			fingerprint: input.fingerprint,
		}
	}
	yield* legacy(
		'connect-webhook-apply-data.rejectWebhookApplyDestination',
		() =>
			rejectWebhookApplyDestination({
				db: input.env.APP_DB,
				userId: callerOwnerId(input.user),
				endpointId,
				fingerprint: input.fingerprint,
			}),
	)
	return {
		ok: false,
		error: 'Approval rejected. The agent must request a new approval link.',
		handle: input.handle,
		fingerprint: input.fingerprint,
	}
})
