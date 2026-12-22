import { ProtocolError } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	brandPersonKeyedOwner,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { chatRoomInput } from '#universal/chat-protocol.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import {
	canReceiveChatNotice,
	canSubscribeToChatNotices,
	loadChatNoticeRoom,
} from '#worker/chat/notice-audience.ts'
import { chatNoticeTopics } from '#worker/chat/notifications.ts'
import { chatEnabled } from '#worker/chat/feature.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	mcpEventCallbackVerificationTtlMs,
	mcpEventSubscriptionDefaultTtlMs,
	mcpEventSubscriptionMaxTtlMs,
	mcpEventSubscriptionMinTtlMs,
	mcpEventSubscriptionsPerPrincipalMax,
	mcpEventsErrorCodes,
	type McpEventDeliveryErrorCategory,
} from './constants.ts'
import {
	McpEventCallbackVerificationError,
	verifyMcpEventCallback,
} from './deliver.ts'
import { listMcpEventSources } from './list-events.ts'
import { decodeWebhookSecret, InvalidWebhookSecretError } from './signing.ts'
import { assertMcpEventCallbackUrl, McpEventCallbackUrlError } from './ssrf.ts'
import {
	buildMcpEventSubscriptionId,
	findRecentMcpEventCallbackVerification,
	loadMcpEventSubscriptionForSubscribe,
	upsertMcpEventSubscription,
	type McpEventSubscriptionKey,
} from './subscriptions-repo.ts'

export const mcpEventsSubscribeParamsSchema = z.looseObject({
	name: z.string().min(1),
	arguments: z.record(z.string(), z.unknown()).optional(),
	delivery: z.looseObject({
		mode: z.string().min(1),
		url: z.string().min(1),
		secret: z.string().optional(),
	}),
	cursor: z.string().nullable().optional(),
	ttlMs: z.number().nonnegative().nullable().optional(),
	maxAgeMs: z.number().nonnegative().nullable().optional(),
})

export const mcpEventsSubscribeResultSchema = z.object({
	id: z.string(),
	refreshBefore: z.string().nullable(),
	cursor: z.null(),
	truncated: z.boolean(),
	deliveryStatus: z
		.object({
			active: z.boolean(),
			lastDeliveryAt: z.string().nullable(),
			lastError: z.string().nullable(),
		})
		.optional(),
})

export type McpEventsSubscribeParams = z.infer<
	typeof mcpEventsSubscribeParamsSchema
>
export type McpEventsSubscribeResult = z.infer<
	typeof mcpEventsSubscribeResultSchema
>

export type McpEventsPrincipal = {
	env: Env
	callerContext: McpCallerContext
	oauthClientId: string
	oauthGrantId: string
}

/**
 * Granted lifetime. Omitted → server default; finite → clamped to
 * [min, max]; `null` (no expiry) is refused with the max finite grant,
 * which the draft allows (`refreshBefore: null` only when granting it).
 */
function grantMcpEventSubscriptionTtlMs(
	ttlMs: number | null | undefined,
): number {
	if (ttlMs === undefined) return mcpEventSubscriptionDefaultTtlMs
	if (ttlMs === null) return mcpEventSubscriptionMaxTtlMs
	return Math.min(
		mcpEventSubscriptionMaxTtlMs,
		Math.max(mcpEventSubscriptionMinTtlMs, Math.floor(ttlMs)),
	)
}

export function requireMcpEventsSubscriptionScope(
	principal: McpEventsPrincipal,
): {
	userId: OwnerId
	teamOrgId: OwnerId | null
} {
	const { user, request } = principal.callerContext
	if (!user?.userId || !request || !principal.oauthClientId) {
		throw new ProtocolError(
			mcpEventsErrorCodes.forbidden,
			'Webhook event subscriptions require an authenticated OAuth principal.',
		)
	}
	// person-keyed (not personal org): subscription rows key on the OAuth
	// principal (person id branded as OwnerId), not the personal org.
	return {
		userId: brandPersonKeyedOwner(user.userId),
		teamOrgId:
			request.org.id === personalOrgIdForPerson(user) ? null : request.org.id,
	}
}

function invalidParams(message: string): ProtocolError {
	return new ProtocolError(mcpEventsErrorCodes.invalidParams, message)
}

function callbackEndpointError(
	reason: McpEventDeliveryErrorCategory,
): ProtocolError {
	return new ProtocolError(
		mcpEventsErrorCodes.callbackEndpointError,
		'CallbackEndpointError',
		{ reason },
	)
}

const chatSubscriptionArguments = chatRoomInput.partial().strict()

async function canSubscribe(
	principal: McpEventsPrincipal,
	name: string,
	args: Record<string, unknown>,
) {
	const { env, callerContext } = principal
	if (chatNoticeTopics.some((topic) => topic === name)) {
		const parsed = chatSubscriptionArguments.safeParse(args)
		if (!parsed.success) {
			throw invalidParams(
				`Event "${name}" accepts only an optional room_id UUID.`,
			)
		}
		const { request } = callerContext
		if (!request || !(await chatEnabled(env.APP_DB, request))) return false
		const roomId = parsed.data.room_id
		if (!roomId) {
			const access = await computeEffectivePermissions({ env, request })
			return canSubscribeToChatNotices(access)
		}
		const room = await loadChatNoticeRoom({
			db: env.APP_DB,
			orgId: request.org.id,
			roomId,
		})
		return room !== null && (await canReceiveChatNotice(env, request, room))
	}
	if (Object.keys(args).length > 0) {
		throw invalidParams(
			`Event "${name}" accepts no arguments; pass {} or omit arguments.`,
		)
	}
	const sources = await listMcpEventSources({ env, callerContext })
	return sources.has(name)
}

export async function subscribeMcpEvent(
	principal: McpEventsPrincipal,
	params: McpEventsSubscribeParams,
	now: Date = new Date(),
): Promise<McpEventsSubscribeResult> {
	const { userId, teamOrgId } = requireMcpEventsSubscriptionScope(principal)
	const db = principal.env.APP_DB
	if (params.delivery.mode !== 'webhook') {
		throw new ProtocolError(mcpEventsErrorCodes.unsupported, 'Unsupported', {
			feature: 'deliveryMode',
			value: params.delivery.mode,
		})
	}
	const secret = params.delivery.secret
	if (!secret) {
		throw invalidParams('delivery.secret is required for webhook delivery.')
	}
	let callbackUrl: string
	try {
		decodeWebhookSecret(secret)
		callbackUrl = assertMcpEventCallbackUrl(params.delivery.url).href
	} catch (error) {
		if (
			error instanceof InvalidWebhookSecretError ||
			error instanceof McpEventCallbackUrlError
		) {
			throw invalidParams(error.message)
		}
		throw error
	}
	const subscriptionArguments = params.arguments ?? {}
	if (!(await canSubscribe(principal, params.name, subscriptionArguments))) {
		throw new ProtocolError(mcpEventsErrorCodes.notFound, 'NotFound', {
			kind: 'event',
			name: params.name,
		})
	}

	const key: McpEventSubscriptionKey = {
		userId,
		teamOrgId,
		oauthClientId: principal.oauthClientId,
		oauthGrantId: principal.oauthGrantId,
		profileId: principal.callerContext.request?.credential.profileId ?? null,
		eventName: params.name,
		arguments: subscriptionArguments,
		callbackUrl,
	}
	const [grantId, legacyId] = await Promise.all([
		buildMcpEventSubscriptionId(key),
		buildMcpEventSubscriptionId({ ...key, oauthGrantId: undefined }),
	])
	const { existing, livePrincipalSubscriptions } =
		await loadMcpEventSubscriptionForSubscribe({
			db,
			env: principal.env,
			key,
			id: grantId,
			legacyId,
			secret,
			now,
		})
	const id = existing?.record.id ?? grantId
	if (
		!existing &&
		livePrincipalSubscriptions >= mcpEventSubscriptionsPerPrincipalMax
	) {
		throw new ProtocolError(
			mcpEventsErrorCodes.resourceExhausted,
			'ResourceExhausted',
			{ limit: 'subscriptions', max: mcpEventSubscriptionsPerPrincipalMax },
		)
	}

	const verifiedSince = new Date(
		now.getTime() - mcpEventCallbackVerificationTtlMs,
	)
	let verifiedAt: string
	if (
		existing?.secretMatches &&
		existing.record.verifiedAt &&
		existing.record.verifiedAt > verifiedSince.toISOString()
	) {
		verifiedAt = existing.record.verifiedAt
	} else {
		const cachedVerifiedAt = await findRecentMcpEventCallbackVerification({
			db,
			env: principal.env,
			userId,
			oauthClientId: principal.oauthClientId,
			callbackUrl,
			secret,
			verifiedSince,
		})
		if (cachedVerifiedAt) {
			verifiedAt = cachedVerifiedAt
		} else {
			try {
				await verifyMcpEventCallback({
					callbackUrl,
					subscriptionId: id,
					secret,
				})
			} catch (error) {
				if (error instanceof McpEventCallbackVerificationError) {
					throw callbackEndpointError(error.reason)
				}
				throw error
			}
			verifiedAt = now.toISOString()
		}
	}

	const refreshBefore = new Date(
		now.getTime() + grantMcpEventSubscriptionTtlMs(params.ttlMs),
	)
	await upsertMcpEventSubscription({
		db,
		env: principal.env,
		id,
		key,
		secret,
		existing,
		refreshBefore,
		verifiedAt,
		now,
	})
	return {
		id,
		refreshBefore: refreshBefore.toISOString(),
		cursor: null,
		// Webhook events have no replay. Chat clients resume through chatRead.
		truncated: params.cursor != null,
		...(existing
			? {
					deliveryStatus: {
						active: existing.record.active,
						lastDeliveryAt: existing.record.lastDeliveryAt,
						lastError: existing.record.lastError,
					},
				}
			: {}),
	}
}
