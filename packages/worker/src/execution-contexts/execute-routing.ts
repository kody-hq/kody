import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { ecpMaxChainContexts } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { z } from 'zod'
import type { CredentialCallMap } from '#worker/credentials/credential-call-map.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RunRecordHandle } from '#worker/run-records/types.ts'
import { ExecutionContextError } from './errors.ts'
import {
	type ExecuteRoutingArgs,
	executeRequirements,
	routeExecute,
} from './routing.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'

export { type ExecuteRoutingArgs } from './routing.ts'

export const executeRoutingInputFields = {
	context: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Execution context to run on: its id (ec_...) or name, or "cloud". A named context never falls back unless fallback is "chain". Omit to use your fallback chain.',
		),
	fallback: z
		.enum(['chain'])
		.optional()
		.describe(
			'"chain" lets a named context that cannot take the run fall back to your chain.',
		),
	requires: z
		.array(z.enum(executeRequirements))
		.max(executeRequirements.length)
		.optional()
		.describe(
			'Local access the run needs ("fs", "lan"). Kody cloud is skipped when this is set.',
		),
	chain: z
		.array(z.string().trim().min(1))
		.min(1)
		.max(ecpMaxChainContexts + 1)
		.optional()
		.describe(
			`This run's own ordered chain, replacing your default chain: up to ${ecpMaxChainContexts} context ids or names, with "cloud" allowed only last. Leaving out "cloud" means the run fails instead of falling back to Kody cloud. Entries that are offline, unusable, lack \`requires\`, are busy (at their concurrent-run limit), or belong to another person when the run can use credentials (a credentials map, a secret or integration placeholder, a kody:runtime credential helper or credentialed call, or any kody: package the code imports, directly or through other packages, that can use one) are skipped before the code starts; if none qualifies the error lists each one and why. On your own contexts a run uses your credentials exactly as in Kody cloud (requests leave from Kody cloud).`,
		),
}

function asksForRouting(args: ExecuteRoutingArgs) {
	return Boolean(
		args.context?.trim() ||
		args.fallback ||
		(args.requires?.length ?? 0) > 0 ||
		(args.chain?.length ?? 0) > 0,
	)
}

/**
 * Execute routing for one call. Null keeps today's hosted path untouched:
 * the flag is off (and no routing field was sent), or there is no person
 * or run record to route for.
 */
export const routeExecuteForCaller = Effect.fn(
	'execute-routing.routeExecuteForCaller',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	args: ExecuteRoutingArgs
	enabled: boolean
	runRecord: RunRecordHandle | null
	code: string | null
	params: unknown
	conversationId: string
	credentials: CredentialCallMap | null
	waitMs: number
	signal?: AbortSignal
}) {
	if (!input.enabled) {
		if (asksForRouting(input.args)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 403,
					code: 'feature_disabled',
					message:
						'context, chain, fallback and requires need the execution-contexts feature flag, which is off for this account. Remove them to run on Kody cloud.',
				}),
			)
		}
		return null
	}
	const request = input.callerContext.request
	const actor = request?.actor
	const runRecord = input.runRecord
	if (!request || !actor || !runRecord) {
		if (asksForRouting(input.args)) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 401,
					code: 'insufficient_scope',
					message: 'Running on an execution context needs a signed-in person.',
				}),
			)
		}
		return null
	}
	if (request.credential.kind === 'execution-context-run') {
		// A nested execute from the operator's own context run runs on Kody
		// cloud, so it cannot re-enter the busy context it came from.
		return null
	}
	return yield* Effect.gen(function* () {
		const argument1 = {
			env: input.env,
			request: {
				userId: actor.userId,
				handle: actor.username ?? null,
				orgId: request.org.id,
				orgSlug: request.org.slug ?? null,
				scopes: (request.credential.scopes as Array<string> | null) ?? null,
				credentialKind: request.credential.kind,
				profileAccess: request.credential.profileId
					? yield* legacy(
							'execute-routing.routeExecuteForCaller.computeEffectivePermissions',
							() => computeEffectivePermissions({ env: input.env, request }),
						)
					: null,
				profileId: request.credential.profileId ?? null,
			},
			args: input.args,
			runId: runRecord.id,
			runRecord,
			code: input.code,
			params: input.params,
			conversationId: input.conversationId,
			credentials: input.credentials,
			apiUrl: input.callerContext.baseUrl,
			waitMs: input.waitMs,
			signal: input.signal,
		}
		return yield* routeExecute(argument1)
	})
})
