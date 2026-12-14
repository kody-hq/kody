import { z } from 'zod'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { classifyTransientDurableObjectError } from '#worker/durable-object-reset-retry.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import { serveLocalExecutePackageGraph } from '#worker/package-runtime/isolated-local-execute-package-graph.ts'
import { localExecutePackageGraphOutputSchema } from '#worker/package-runtime/local-execute-package-graph-output.ts'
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
const localExecutePackageGraphInputSchema = z.union([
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
	firstWasmModuleName: string | undefined
	clientCapabilities: ReadonlySet<string> | undefined
}) {
	if (input.clientCapabilities?.has(wasmModulesClientCapability)) return
	if (input.firstWasmModuleName === undefined) return
	throw invalidRequest(
		`Package graph module "${input.firstWasmModuleName}" is WebAssembly, which this CLI cannot load. Update @kodycodes/cli and try again.`,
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
			let response: Response | undefined
			try {
				const graph = await runWithRequestPermissions(
					{ env: ctx.env, request: ctx.callerContext.request },
					() =>
						serveLocalExecutePackageGraph({
							env: ctx.env,
							baseUrl: ctx.callerContext.baseUrl,
							userId: requireMcpRequest(ctx.callerContext).org.id,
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
				const { entryPackageIds, firstBundleMissingDependencyIds, packageIds } =
					graph
				response = graph.response
				assertClientCanLoadPackageGraph({
					firstWasmModuleName: graph.firstWasmModuleName,
					clientCapabilities: ctx.clientCapabilities,
				})
				if (
					ctx.principal.kind === 'execution-context-run' &&
					(packageIds.length > 0 || firstBundleMissingDependencyIds)
				) {
					// Before the response: the run cannot load a package Kody has not recorded.
					const { ecid, runId } = ctx.principal
					await withDeadline(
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
										...(firstBundleMissingDependencyIds
											? { firstBundleMissingDependencyIds }
											: {}),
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
				}
				return response
			} catch (error) {
				// Keep the operation error if the rejected response stream also fails to cancel.
				await response?.body?.cancel().catch(() => {})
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
