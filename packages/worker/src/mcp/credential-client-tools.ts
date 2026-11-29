// effect-edge: sandbox credential RPC callbacks
/**
 * Host tools behind the sandbox `credential()` client (ADR 0068). They are
 * runtime helpers, not capabilities: they exist only inside a run (or a
 * CapabilityProxy session for CLI `--local`) and return structured errors as
 * values, so the sandbox can rebuild them with `code` and `retryWith`.
 */
import * as Effect from 'effect/Effect'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { credentialCallMapToJson } from '#worker/credentials/credential-call-map.ts'
import {
	callToolWithCredentialClient,
	openCredentialClient,
	openCredentialClients,
	refreshCredentialClient,
	signWithCredentialClient,
	CredentialClientError,
	toCredentialClientError,
	validateCredentialCallMap,
	type CredentialClientContext,
} from '#worker/credentials/credential-client.ts'
import { credentialClientToolNames } from './execute-modules/credential-client-source.ts'
import type {
	AdditionalKodyTools,
	CredentialClientToolOptions,
} from './runtime-helper-manifest.ts'

function readArgs(args: unknown): Record<string, unknown> {
	return args && typeof args === 'object' && !Array.isArray(args)
		? (args as Record<string, unknown>)
		: {}
}

function asResult<A>(run: Effect.Effect<A, unknown>) {
	return run.pipe(
		Effect.map((value) => ({ ok: true, value })),
		Effect.catch((error) => {
			const structured = toCredentialClientError(error)
			return structured
				? Effect.succeed({ ok: false, error: structured.body })
				: Effect.fail(error)
		}),
	)
}

export function createCredentialClientOwnerOnlyMessage(packageId: string) {
	return `credential() for package "${packageId}" is only available to that package's own code. Importer code and other packages in the same run cannot open its credentials by naming its package id; call an export of that package so its own credential() opens them.`
}

/**
 * The package a hosted credential client call acts as: the calling package
 * the host bound (GHSA-5fv3), never an id the sandbox names. A claimed id is
 * accepted only when it is that package.
 */
export function resolveCallerCredentialPackageId(input: {
	requested: unknown
	callerPackageId: string | null
}): string | null {
	const caller = input.callerPackageId?.trim() || null
	const requested =
		typeof input.requested === 'string' ? input.requested.trim() : ''
	if (requested && requested !== caller) {
		throw new CredentialClientError({
			code: 'credential_denied',
			message: createCredentialClientOwnerOnlyMessage(requested),
			retryWith: [],
		})
	}
	return caller
}

export function createCredentialClientKodyTools(input: {
	env: Env
	callerContext: McpCallerContext
	options: CredentialClientToolOptions
}): AdditionalKodyTools {
	const resolvePackageId = (args: Record<string, unknown>) =>
		legacy('resolveCredentialToolPackageId', () =>
			input.options.resolvePackageId(args.packageId),
		)
	const context = (args: Record<string, unknown>) =>
		resolvePackageId(args).pipe(
			Effect.map((packageId): CredentialClientContext => ({
				env: input.env,
				callerContext: input.callerContext,
				binding: input.options.binding,
				packageId,
				callMap: input.options.callMap ?? null,
				runNeeds: input.options.runNeeds,
				runEntries: input.options.runEntries
					? () => input.options.runEntries!(args.packageId)
					: undefined,
				packageAppAuthority: input.options.packageAppAuthority ?? null,
				waitUntil: input.options.waitUntil,
			})),
		)
	const tool =
		(
			label: string,
			invoke: (
				context: CredentialClientContext,
				args: Record<string, unknown>,
			) => Promise<unknown>,
		) =>
		(raw: unknown) => {
			const args = readArgs(raw)
			return runEdge(
				asResult(
					context(args).pipe(
						Effect.flatMap((ctx) => legacy(label, () => invoke(ctx, args))),
					),
				),
			)
		}
	return {
		[credentialClientToolNames.open]: tool(
			'openCredentialClient',
			openCredentialClient,
		),
		[credentialClientToolNames.openAll]: tool(
			'openCredentialClients',
			openCredentialClients,
		),
		[credentialClientToolNames.check]: (raw) => {
			const args = readArgs(raw)
			return runEdge(
				asResult(
					Effect.gen(function* () {
						const callMap = input.options.callMap ?? null
						if (!callMap) return { warnings: [] }
						const packageId = yield* resolvePackageId(args)
						const { warnings, map } = yield* legacy(
							'validateCredentialCallMap',
							() =>
								validateCredentialCallMap({
									env: input.env,
									request: input.callerContext.request ?? null,
									map: callMap,
									packageIds: packageId ? [packageId] : [],
									strict: args.strict === true,
									baseUrl: input.callerContext.baseUrl,
								}),
						)
						return { warnings, credentials: credentialCallMapToJson(map) }
					}),
				),
			)
		},
		[credentialClientToolNames.sign]: tool(
			'signWithCredentialClient',
			signWithCredentialClient,
		),
		[credentialClientToolNames.callTool]: tool(
			'callToolWithCredentialClient',
			callToolWithCredentialClient,
		),
		[credentialClientToolNames.refresh]: tool(
			'refreshCredentialClient',
			refreshCredentialClient,
		),
	}
}
