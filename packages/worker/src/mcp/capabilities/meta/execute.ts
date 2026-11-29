// effect-edge: register detached module execution with Worker waitUntil
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as Fiber from 'effect/Fiber'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { z } from 'zod'
import { buildExecuteAttributionMetadata } from '#worker/run-records/execute-attribution.ts'
import {
	defaultExecutionResponseLimitBytes,
	getExecutionErrorDetails,
	limitExecutionResultValue,
} from '#mcp/executor.ts'
import { entitlementStructuredContent } from '#mcp/entitlement-metadata.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { getInboundRequestSignal } from '#mcp/inbound-request-signal.ts'
import { admitHostedExecuteCall } from '#mcp/execute-admission.ts'
import { runModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import { walletGuardActorUserId } from '#worker/wallet-guard/enforce.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	conversationIdInputField,
	memoryContextInputField,
	resolveConversationId,
} from '#mcp/tools/tool-call-context.ts'
import {
	abandonRunRecord,
	claimRunRecord,
	finishRunRecord,
	getRunRecord,
	getRunRecordByIdempotencyKey,
} from '#worker/run-records/service.ts'
import {
	runRecordMaxIdempotencyKeyLength,
	type RunRecordHandle,
} from '#worker/run-records/types.ts'

const executeOutputSchema = z.object({
	ok: z.boolean(),
	conversationId: z.string(),
	runId: z.string().optional(),
	replayed: z.boolean().optional(),
	inProgress: z.boolean().optional(),
	status: z.enum(['running', 'success', 'error']).optional(),
	returnedBytes: z.number().int().nonnegative().optional(),
	truncated: z.boolean().optional(),
	note: z.string().optional(),
	result: z.unknown().optional(),
	error: z.string().optional(),
	errorDetails: z.unknown().optional(),
	entitlement: z.unknown().optional(),
	logs: z.array(z.unknown()),
	serverTiming: z
		.array(
			z.object({
				name: z.string(),
				durationMs: z.number().nonnegative(),
			}),
		)
		.optional(),
})

export const executeCapability = defineDomainCapability(
	capabilityDomainNames.meta,
	{
		name: 'execute',
		contextRuns: 'deny',
		orgPermission: 'org:execute',
		description:
			'Run `execute({ code, params })`: one ephemeral ESM module whose default export receives `params`. Example: `export default async function main(params) { return await kody.emailSend(params) }`. Same user and module graph reuse one isolate for the UTC day when varying args stay in `params`. Use this inside package and execute runtimes when reusable code needs the same module execution surface as the public MCP execute tool.',
		keywords: ['execute', 'kody', 'module', 'sandbox', 'runtime', 'params'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			code: z
				.string()
				.min(1)
				.describe(
					'Single ESM module string with imports/exports and a default export to execute.',
				),
			params: z
				.record(z.string(), z.unknown())
				.optional()
				.describe(
					'JSON object passed as the first argument to the default export. Put varying capability args here so the same `code` graph is reused.',
				),
			responseLimit: z
				.number()
				.int()
				.min(1)
				.optional()
				.describe(
					'Soft cap on the size of the value returned from the module default export.',
				),
			conversationId: conversationIdInputField,
			memoryContext: memoryContextInputField,
			idempotencyKey: z
				.string()
				.min(1)
				.max(runRecordMaxIdempotencyKeyLength)
				.optional()
				.describe(
					`Optional caller-supplied idempotency key (max ${runRecordMaxIdempotencyKeyLength} chars). When set, replay a finished or in-progress run with the same key instead of starting another sandbox. Omit it for ordinary calls; those runs are still kept in Activity.`,
				),
		}),
		outputSchema: executeOutputSchema,
		handler(
			args: {
				code: string
				params?: Record<string, unknown>
				responseLimit?: number
				conversationId?: string
				idempotencyKey?: string
			},
			ctx: CapabilityContext,
		) {
			return Effect.gen(function* () {
				const callerContext = ctx.callerContext
				const conversationId = resolveConversationId(args.conversationId)
				const idempotencyKey = args.idempotencyKey?.trim() || null
				// person-keyed (not personal org): metering / run records
				const userId = callerContext.user
					? personalOrgId(callerContext.user.userId)
					: null
				const existingStorageId =
					callerContext.storageContext?.storageId || null

				if (idempotencyKey && userId) {
					const existing = yield* getRunRecordByIdempotencyKey({
						env: ctx.env,
						userId,
						idempotencyKey,
						surface: 'execute',
					})
					if (existing) {
						if (existing.status === 'running') {
							return {
								// Match the public execute tool: in-progress is not a
								// failure — callers should poll runGet / retry the key.
								ok: true,
								conversationId,
								runId: existing.id,
								inProgress: true,
								status: 'running' as const,
								logs: [],
							}
						}
						const retained = existing.metadata['result']
						if (existing.status === 'error') {
							return {
								ok: false,
								conversationId,
								runId: existing.id,
								replayed: true,
								status: 'error' as const,
								...replayedExecuteError(existing.errorMessage),
								...(retained !== undefined ? { result: retained } : {}),
								logs: [],
							}
						}
						return {
							ok: true,
							conversationId,
							runId: existing.id,
							replayed: true,
							status: 'success' as const,
							result: retained,
							logs: [],
						}
					}
				}

				// This starts a run on Kody cloud, so it passes the same runaway brake
				// and daily ceiling as the execute tool. The identical-call loop brake
				// is left out: package code may repeat one call on purpose.
				const ownerId = ownerIdFromCaller(callerContext)
				if (callerContext.user && ownerId) {
					yield* admitHostedExecuteCall({
						env: ctx.env,
						ownerId,
						email: entitlementEmailForOwner(callerContext, ownerId),
						actorUserId: walletGuardActorUserId(callerContext.request),
					})
				}

				let claimedRunHandle: RunRecordHandle | null = null
				const executeRunMetadata = {
					conversationId,
					...buildExecuteAttributionMetadata(),
				}
				if (idempotencyKey && userId) {
					const claim = yield* claimRunRecord({
						env: ctx.env,
						userId,
						request: callerContext.request,
						context: {
							surface: 'execute',
							name: null,
							storageId: existingStorageId,
							idempotencyKey,
							metadata: executeRunMetadata,
						},
					})
					if (!claim) {
						return {
							ok: false,
							conversationId,
							error:
								'Unable to claim execute idempotency key; RUN_LOG is unavailable.',
							logs: [],
						}
					}
					if (!claim.claimed) {
						if (claim.run.status === 'running') {
							return {
								ok: true,
								conversationId,
								runId: claim.run.id,
								inProgress: true,
								status: 'running' as const,
								logs: [],
							}
						}
						const retained = claim.run.metadata['result']
						if (claim.run.status === 'error') {
							return {
								ok: false,
								conversationId,
								runId: claim.run.id,
								replayed: true,
								status: 'error' as const,
								...replayedExecuteError(claim.run.errorMessage),
								...(retained !== undefined ? { result: retained } : {}),
								logs: [],
							}
						}
						return {
							ok: true,
							conversationId,
							runId: claim.run.id,
							replayed: true,
							status: 'success' as const,
							result: retained,
							logs: [],
						}
					}
					claimedRunHandle = claim.handle
				}

				const tryExit = yield* Effect.exit(
					Effect.gen(function* () {
						// effect-migration: needs packages/worker/src/isolate-memo.ts:isolateMemo to bridge Promise loaders before passing them to the Effect cache
						const execution = runModuleWithRegistry(
							ctx.env,
							callerContext,
							args.code,
							args.params,
							{
								runRecordHandle: claimedRunHandle,
								waitUntil: ctx.waitUntil,
								reportProgress: ctx.reportProgress,
								signal: getInboundRequestSignal(),
								runRecord: {
									surface: 'execute',
									name: null,
									storageId: existingStorageId,
									idempotencyKey,
									metadata: executeRunMetadata,
								},
							},
						)
						if (!ctx.waitUntil) return yield* execution
						const running = yield* execution.pipe(
							Effect.forkDetach({ startImmediately: true }),
						)
						ctx.waitUntil(runEdge(Fiber.await(running).pipe(Effect.asVoid)))
						return yield* Fiber.join(running)
					}),
				)
				if (Exit.isFailure(tryExit)) {
					if (Cause.hasInterrupts(tryExit.cause))
						return yield* Effect.failCause(tryExit.cause)
					const cause = Cause.squash(tryExit.cause)

					if (claimedRunHandle) {
						const current = yield* getRunRecord({
							env: ctx.env,
							userId: claimedRunHandle.userId,
							runId: claimedRunHandle.id,
						})
						if (current?.run.status === 'running') {
							yield* finishRunRecord({
								env: ctx.env,
								handle: claimedRunHandle,
								status: 'error',
								error: cause,
							})
						} else if (!current) {
							yield* abandonRunRecord({
								env: ctx.env,
								handle: claimedRunHandle,
							})
						}
					}
					return {
						ok: false,
						conversationId,
						...(claimedRunHandle ? { runId: claimedRunHandle.id } : {}),
						error: getErrorMessage(cause),
						errorDetails: getExecutionErrorDetails(cause, {
							orgSlug: callerContext.request?.org.slug,
							adHocExecute: true,
						}),
						...entitlementStructuredContent(cause),
						logs: [],
					}
				}
				const result = tryExit.value
				const logs = result.logs ?? []
				const serverTiming =
					result.serverTiming && result.serverTiming.length > 0
						? result.serverTiming
						: undefined
				const runId =
					typeof result.runId === 'string'
						? result.runId
						: (claimedRunHandle?.id ?? undefined)

				if (result.error) {
					return {
						ok: false,
						conversationId,
						...(runId ? { runId } : {}),
						error: getErrorMessage(result.error),
						errorDetails: getExecutionErrorDetails(result.error, {
							orgSlug: callerContext.request?.org.slug,
							adHocExecute: true,
						}),
						...entitlementStructuredContent(result.error),
						logs,
						...(serverTiming ? { serverTiming } : {}),
					}
				}

				const limitedResult = limitExecutionResultValue(
					result.result,
					args.responseLimit ?? defaultExecutionResponseLimitBytes,
				)
				return {
					ok: true,
					conversationId,
					...(runId ? { runId } : {}),
					returnedBytes: limitedResult.returnedBytes,
					...(limitedResult.truncated
						? {
								truncated: true,
								note: limitedResult.note,
							}
						: {}),
					result: limitedResult.value,
					logs,
					...(serverTiming ? { serverTiming } : {}),
				}
			})
		},
	},
)

function replayedExecuteError(errorMessage: string | null | undefined) {
	const error = errorMessage ?? 'Execute failed (replayed from run record).'
	return {
		error,
		...entitlementStructuredContent(error),
	}
}
