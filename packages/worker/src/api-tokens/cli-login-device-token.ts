import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { McpCallerError } from '#mcp/caller-error.ts'
import type { ApiInvocationContext } from '#worker/open-api/context.ts'
import { invalidRequest } from '#worker/open-api/errors.ts'
import { cliTokenScopes, mintCliToken } from './cli-token.ts'
import { resolveApiTokenLifetime, type ApiTokenSecretView } from './service.ts'

export const cliLoginDeviceTokenName = 'kody-cli'

/** Scopes on a `kody login` device token: the shared CLI token scopes. */
export const cliLoginDeviceTokenScopes = cliTokenScopes

export const mintCliLoginDeviceToken = Effect.fn(
	'cli-login-device-token.mintCliLoginDeviceToken',
)(function* (input: {
	ctx: ApiInvocationContext
	lifetime?: string
	idleTtlSeconds?: number
	maxLifetimeSeconds?: number
	name?: string
}): Effect.fn.Return<
	ApiTokenSecretView & { login_org: { slug: string } | null },
	unknown
> {
	if (input.ctx.principal.kind !== 'mcp-oauth') {
		return yield* Effect.fail(
			invalidRequest(
				'POST /v1/tokens/device accepts the official CLI login OAuth access token. Send that bearer once; store the returned kody_at_ token.',
			),
		)
	}
	let lifetime: ReturnType<typeof resolveApiTokenLifetime>
	yield* Effect.sync(() => {
		lifetime = resolveApiTokenLifetime({
			lifetime: input.lifetime,
			idleTtlSeconds: input.idleTtlSeconds,
			maxLifetimeSeconds: input.maxLifetimeSeconds,
		})
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						if (error instanceof McpCallerError)
							return yield* Effect.fail(invalidRequest(error.message))
						return yield* Effect.fail(error)
					}),
		),
	)
	const result3 = yield* Effect.gen(function* () {
		const minted = yield* mintCliToken({
			db: input.ctx.env.APP_DB,
			userId: input.ctx.callerContext.user.userId,
			orgBinding: 'user',
			name: input.name?.trim() || cliLoginDeviceTokenName,
			idleTtlSeconds: lifetime.idleTtlSeconds,
			maxLifetimeSeconds: lifetime.maxLifetimeSeconds,
			createdVia: 'cli-login',
		})
		const slug = input.ctx.callerContext.request?.org.slug?.trim() ?? ''
		return {
			value: {
				...minted,
				login_org: slug ? { slug } : null,
			},
		} as const
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						if (error instanceof McpCallerError)
							return yield* Effect.fail(invalidRequest(error.message))
						return yield* Effect.fail(error)
					}),
		),
	)
	return result3.value
})
