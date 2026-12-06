import { z } from 'zod'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { classifyTransientDurableObjectError } from '#worker/durable-object-reset-retry.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { serveLocalExecutePackageGraph } from '#worker/package-runtime/isolated-local-execute-package-graph.ts'
import {
	LocalExecutePackageGraphError,
	synthesizeLocalExecutePackageGraphEntry,
} from '#worker/package-runtime/local-execute-package-graph.ts'
import { ApiError, invalidRequest, toApiError } from './errors.ts'
import { wasmModulesClientCapability } from './client-capabilities.ts'
import {
	parseNativeInput,
	requireLocalExecuteHttpPrincipal,
	type NativeApiOperationDefinition,
} from './native-operation-helpers.ts'
import type { NativeApiOperationId } from './operations.ts'
import { maxApiRequestBodyBytes } from './request-params.ts'

/**
 * Headroom under `maxApiRequestBodyBytes` for the JSON wrapper
 * (`{"code":"…","imports":[…],…}`) so typical UTF-8 source at this ceiling
 * still fits the body reader. 64 KiB covers wrapper keys plus ordinary
 * escaping. Pathological JSON expansion (newline-heavy source: each `\n`
 * becomes `\\n`) can still 413 at `readJsonBody` as `payload_too_large`
 * before this module's code-too-large message runs (#3846).
 */
const packageGraphCodeBodyOverheadBytes = 64 * 1024

/**
 * Inline `code` ceiling for package-graph. Capped just under the Open API JSON
 * body limit (`maxApiRequestBodyBytes`, 5 MiB) for typical UTF-8 source so the
 * whole request still fits. Escape expansion is not part of this budget —
 * oversized escaped payloads return `payload_too_large` from the HTTP body
 * reader. Publish allows larger repo source files via Artifacts git
 * (`maxRepoSourceFileBytes`, 10 MiB); callers with modules that large (or who
 * do not want to POST a multi-megabyte `kody dev` worker bundle) should pass
 * `imports` instead of inlining the whole bundle.
 */
export const maxLocalExecutePackageGraphCodeBytes =
	maxApiRequestBodyBytes - packageGraphCodeBodyOverheadBytes

const packageGraphImportsSchema = z.array(z.string().min(1).max(512)).max(64)

const packageGraphConversationIdSchema = z.string().min(1).max(128).optional()

const packageGraphRevisionSchema = z
	.string()
	.regex(/^[0-9a-f]{64}$/)
	.describe(
		'`revision` from an earlier response the client still holds. When the graph is unchanged, origin answers `unchanged: true` with only the per-caller runtime shim; access is checked on every request either way.',
	)

const packageGraphCodeTextEncoder = new TextEncoder()

/**
 * Top-level API `error.message` when inline `code` exceeds the ceiling.
 * Must include the actual size and the limit — callers (CLI / `kody dev`)
 * surface this string directly; burying it under Zod `issues` left a bare
 * "Invalid parameters." that Patch's TanStack retest hit.
 */
export function packageGraphCodeTooLargeMessage(byteLength: number): string {
	return `code is ${byteLength} UTF-8 bytes; the maximum is ${maxLocalExecutePackageGraphCodeBytes} (Open API JSON body limit minus wrapper headroom). Pass imports instead of inlining a large bundle.`
}

/**
 * Reject oversized `code` before `parseNativeInput` so the public message is
 * the size text, not the generic "Invalid parameters." envelope.
 */
function assertPackageGraphCodeWithinLimit(params: unknown): void {
	if (
		params === null ||
		typeof params !== 'object' ||
		Array.isArray(params) ||
		!('code' in params) ||
		typeof (params as { code: unknown }).code !== 'string'
	) {
		return
	}
	const code = (params as { code: string }).code
	const byteLength = packageGraphCodeTextEncoder.encode(code).byteLength
	if (
		byteLength > maxLocalExecutePackageGraphCodeBytes ||
		code.length > maxLocalExecutePackageGraphCodeBytes
	) {
		throw invalidRequest(packageGraphCodeTooLargeMessage(byteLength))
	}
}

const packageGraphCodeSchema = z
	.string()
	.min(1)
	// OpenAPI maxLength (characters). UTF-8 byte refine below is authoritative
	// so multibyte source cannot slip past the JSON body budget.
	.max(maxLocalExecutePackageGraphCodeBytes)
	.superRefine((value, ctx) => {
		const byteLength = packageGraphCodeTextEncoder.encode(value).byteLength
		if (byteLength > maxLocalExecutePackageGraphCodeBytes) {
			ctx.addIssue({
				code: 'custom',
				message: packageGraphCodeTooLargeMessage(byteLength),
			})
		}
	})

/**
 * `code` and/or `imports` (at least one). Union keeps OpenAPI `anyOf` branches
 * with required keys so the document does not advertise an empty optional body.
 */
export const localExecutePackageGraphInputSchema = z.union([
	z
		.object({
			code: packageGraphCodeSchema,
			imports: packageGraphImportsSchema.optional(),
			conversationId: packageGraphConversationIdSchema,
			knownRevision: packageGraphRevisionSchema.optional(),
		})
		.strict(),
	z
		.object({
			imports: packageGraphImportsSchema,
			code: packageGraphCodeSchema.optional(),
			conversationId: packageGraphConversationIdSchema,
			knownRevision: packageGraphRevisionSchema.optional(),
		})
		.strict(),
])

export const localExecutePackageGraphOutputSchema = z.object({
	modules: z.array(
		z.union([
			z.object({
				name: z.string().min(1),
				esModule: z.string(),
			}),
			z.object({
				name: z.string().min(1),
				wasm: z.object({
					sha256: z.string().regex(/^[0-9a-f]{64}$/),
					byteSize: z.number().int().nonnegative(),
					base64: z.string().optional(),
					grant: z
						.string()
						.optional()
						.describe(
							'Grant for `GET /v1/local-execute/package-wasm/{sha256}` (header `Kody-Package-Wasm-Grant`) when `base64` is absent.',
						),
				}),
			}),
		]),
	),
	imports: z.array(z.string()),
	warnings: z.array(z.string()),
	packageBindings: z.record(z.string(), z.string()),
	packageIdsByImport: z.record(z.string(), z.string()),
	revision: z
		.string()
		.optional()
		.describe(
			'Content address of the graph (package commits and artifacts). Send it back as `knownRevision` to skip module text that has not changed.',
		),
	unchanged: z
		.literal(true)
		.optional()
		.describe(
			'Set when `knownRevision` still matches: `modules` then holds only the per-caller runtime shim, which replaces the same-named module in the cached graph.',
		),
})

export type LocalExecutePackageGraphOperationId = Extract<
	NativeApiOperationId,
	'localExecutePackageGraph'
>

/**
 * Old CLIs cannot load Wasm from a package graph, so a graph with a Wasm
 * module answers an update prompt unless the client listed `wasm-modules`.
 * A Wasm module carries `wasm` in place of `esModule`.
 */
function assertClientCanLoadPackageGraph(input: {
	modules: Array<{ name: string; wasm?: unknown }>
	clientCapabilities: ReadonlySet<string> | undefined
}) {
	if (input.clientCapabilities?.has(wasmModulesClientCapability)) return
	const wasmModule = input.modules.find((module) => module.wasm !== undefined)
	if (!wasmModule) return
	throw invalidRequest(
		`Package graph module "${wasmModule.name}" is WebAssembly, which this CLI cannot load. Update @kodycodes/cli and try again.`,
		{ code: 'client_capability_required' },
	)
}

export const localExecutePackageGraphOperationDefinitions: Record<
	LocalExecutePackageGraphOperationId,
	NativeApiOperationDefinition
> = {
	localExecutePackageGraph: {
		summary: 'Download stamped package modules for local execute',
		description:
			'Resolve published, stamped `kody:@…` importable-module artifacts for an ad hoc execute module so `@kodycodes/cli execute --local` / `kody dev` can embed them in workerd. Uses the same static-import scanner and resolution policy as cloud execute (packages resolve only in the caller org). Pass inline `code` (up to just under the Open API JSON body limit of 5 MiB, leaving room for the JSON wrapper) and/or `imports`; when only `imports` is set, origin synthesizes a tiny entry so multi-megabyte worker bundles (TanStack / React apps) do not need to be posted. Does **not** execute the user module and does not meter `dynamic_worker_day`. Builds run in an isolated builder and are cached per imported package commit; a build over the builder limits answers `400 package_graph_resource_limit` naming the packages, and a graph over 32 MiB of module text answers `400 package_graph_too_large` with its size, the limit, and its largest modules. CapabilityProxy remains for per-call `kody:runtime` hops during the later local run. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
		inputSchema: localExecutePackageGraphInputSchema,
		outputSchema: localExecutePackageGraphOutputSchema,
		readOnly: true,
		async handler(params, ctx) {
			requireLocalExecuteHttpPrincipal(ctx)
			assertPackageGraphCodeWithinLimit(params)
			const input = parseNativeInput(
				localExecutePackageGraphInputSchema,
				params,
			)
			const code =
				input.code ??
				synthesizeLocalExecutePackageGraphEntry(input.imports ?? [])
			const ownerId = ownerIdFromCaller(ctx.callerContext)
			try {
				const { entryPackageIds, ...graph } = await runWithRequestPermissions(
					{ env: ctx.env, request: ctx.callerContext.request },
					() =>
						serveLocalExecutePackageGraph({
							env: ctx.env,
							baseUrl: ctx.callerContext.baseUrl,
							userId: ownerId,
							actorUserId: ctx.callerContext.request?.actor?.userId ?? null,
							code,
							request: ctx.callerContext.request,
							...(input.knownRevision
								? { knownRevision: input.knownRevision }
								: {}),
							...(ctx.principal.kind === 'execution-context-run' &&
							ctx.principal.automationHandler
								? {
										internalAutomationHandler: ctx.principal.automationHandler,
									}
								: {}),
						}),
				)
				assertClientCanLoadPackageGraph({
					modules: graph.modules,
					clientCapabilities: ctx.clientCapabilities,
				})
				const packageIds = Object.keys(graph.packageBindings)
				if (
					ctx.principal.kind === 'execution-context-run' &&
					packageIds.length > 0
				) {
					// Before the response: the run cannot load a package Kody has not recorded.
					const { ecid, runId } = ctx.principal
					const recorded = await withDeadline(
						{
							label: 'execution_context.record_run_packages',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						async (signal) => {
							for (const canRetry of [true, false]) {
								try {
									return await sessionStub(ctx.env, ecid).recordRunPackages({
										runId,
										entryPackageIds,
										packageIds,
									})
								} catch (error) {
									if (!classifyTransientDurableObjectError(error)) throw error
									if (signal.aborted) throw signal.reason
									if (!canRetry) {
										throw toApiError(error, {
											operation: 'localExecutePackageGraph',
										})
									}
								}
							}
						},
					)
					if (recorded?.prewarmPackageId && ownerId && ctx.waitUntil) {
						const packageId = recorded.prewarmPackageId
						ctx.waitUntil(
							Promise.resolve()
								.then(() => {
									const storage = ctx.env.STORAGE_RUNNER
									const id = storageRunnerDurableObjectName(
										ownerId,
										buildPackageStorageId(packageId),
									)
									return storage.get(storage.idFromName(id)).prewarm(runId)
								})
								.catch((error: unknown) => {
									console.warn(
										'execution-context-storage-prewarm-failed',
										error,
									)
								}),
						)
					}
				}
				return graph
			} catch (error) {
				throw toLocalExecutePackageGraphApiError(error)
			}
		},
	},
}

function toLocalExecutePackageGraphApiError(error: unknown): ApiError {
	if (error instanceof ApiError) return error
	if (error instanceof LocalExecutePackageGraphError) {
		return new ApiError({
			status: 400,
			code: error.code,
			message: error.message,
			...(error.details ? { details: error.details } : {}),
		})
	}
	throw error
}
