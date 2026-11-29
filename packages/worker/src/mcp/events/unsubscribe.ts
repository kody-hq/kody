import * as Effect from 'effect/Effect'
import { z } from 'zod'
import { requireMcpEventsUserId, type McpEventsPrincipal } from './subscribe.ts'
import {
	buildMcpEventSubscriptionId,
	deleteMcpEventSubscription,
} from './subscriptions-repo.ts'

export const mcpEventsUnsubscribeParamsSchema = z.looseObject({
	name: z.string().min(1),
	arguments: z.record(z.string(), z.unknown()).optional(),
	delivery: z.looseObject({
		mode: z.string().optional(),
		url: z.string().min(1),
	}),
})

export const mcpEventsUnsubscribeResultSchema = z.object({})

export type McpEventsUnsubscribeParams = z.infer<
	typeof mcpEventsUnsubscribeParamsSchema
>

/**
 * Resolve by the same key as subscribe (principal, url, name, arguments) and
 * delete. Idempotent: an unknown key (or an unparseable URL, which can never
 * have been subscribed) still returns `{}`.
 */
export const unsubscribeMcpEvent = Effect.fn(
	'events-unsubscribe.unsubscribeMcpEvent',
)(function* (
	principal: McpEventsPrincipal,
	params: McpEventsUnsubscribeParams,
) {
	const userId = yield* Effect.try({
		try: () => requireMcpEventsUserId(principal),
		catch: (cause) =>
			cause instanceof Error ? cause : new Error(String(cause)),
	})
	const parsed = URL.parse(params.delivery.url)
	if (!parsed) {
		return {} as Record<string, never>
	}
	const id = yield* buildMcpEventSubscriptionId({
		userId,
		oauthClientId: principal.oauthClientId,
		profileId: principal.callerContext.request?.credential.profileId ?? null,
		eventName: params.name,
		arguments: params.arguments ?? {},
		callbackUrl: parsed.href,
	})
	yield* deleteMcpEventSubscription({ db: principal.env.APP_DB, userId, id })
	return {} as Record<string, never>
})
