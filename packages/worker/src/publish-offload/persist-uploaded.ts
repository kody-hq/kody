// effect-edge: package artifact builder callbacks must return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import {
	publishedPackageArtifactBuildKey,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/package-artifact-targets.ts'
import { isPackageWasmModulesEnabledForOwner } from '#worker/package-runtime/package-wasm-flag.ts'
import {
	persistPublishedPackageArtifactTargets,
	type PublishedPackageArtifactBuilders,
} from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import { mergePublishedArtifactDependencies } from '#worker/package-runtime/module-graph-import-rewriting.ts'
import {
	type LoadedDependencyPackage,
	resolveKodyDependenciesForEntryPoint,
} from '#worker/package-runtime/module-graph-workspace.ts'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	DeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { decodeUntrusted } from '#worker/decode-request-body.ts'
import { publishBuildDocumentSchema } from './document-schema.ts'
import {
	publishBuildArtifactWriteDeadlineMs,
	publishBuildDependencyResolveDeadlineMs,
} from './policy.ts'
import {
	finishPublishBuild,
	getPublishBuild,
	readPublishBuildDocument,
	publishBuildBlobKey,
} from './store.ts'
import {
	collectLinkedPackageImports,
	type LinkedDependencyArtifactCache,
	linkUploadedPackageImports,
} from './link-dependencies.ts'
import type {
	PersistUploadedPublishBuildResult,
	PublishBuildModuleEntry,
	PublishBuildTargetEntry,
} from './types.ts'
import {
	assertSameBuildUploadMatches,
	assertSupportedBuilderVersion,
	matchUploadedTargets,
	PublishBuildVerificationError,
	verifySourceManifest,
	verifyUploadedTargetModules,
} from './verify.ts'

const decoder = new TextDecoder()

const readModule = Effect.fn('publish-offload.persist-uploaded.readModule')(
	function* (input: {
		bucket: R2Bucket
		buildId: string
		entry: PublishBuildModuleEntry
	}) {
		const parts: Array<Uint8Array> = []
		let size = 0
		for (const chunk of input.entry.chunks) {
			const bytes = yield* withDeadline(
				{ label: 'publish_build_blob.get', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					input.bucket
						.get(publishBuildBlobKey(input.buildId, chunk))
						.then((object) =>
							object
								? object.arrayBuffer().then((buf) => new Uint8Array(buf))
								: null,
						),
			)
			if (!bytes) {
				return yield* Effect.fail(
					new PublishBuildVerificationError(
						`chunk ${chunk.slice(0, 12)} was never uploaded (or expired); upload the build again.`,
					),
				)
			}
			parts.push(bytes)
			size += bytes.byteLength
			if (size > input.entry.size) {
				return yield* Effect.fail(
					new PublishBuildVerificationError(
						'an uploaded module is larger than its manifest size.',
					),
				)
			}
		}
		const joined = new Uint8Array(size)
		let offset = 0
		for (const part of parts) {
			joined.set(part, offset)
			offset += part.byteLength
		}
		// Mirrors workerLoaderModuleBytes: `<kind>\0<content>`.
		const separator = joined.indexOf(0)
		if (separator < 0) {
			return yield* Effect.fail(
				new PublishBuildVerificationError(
					'an uploaded module has no kind tag.',
				),
			)
		}
		const kind = decoder.decode(joined.subarray(0, separator))
		const body = joined.subarray(separator + 1)
		switch (kind) {
			case 'js':
				return { js: decoder.decode(body) }
			case 'cjs':
				return { cjs: decoder.decode(body) }
			case 'text':
				return { text: decoder.decode(body) }
			case 'json': {
				const parsed = parseJsonText(decoder.decode(body))
				if (parsed.kind === 'invalid_json') {
					return yield* Effect.fail(
						new PublishBuildVerificationError(
							'an uploaded JSON module is not valid JSON.',
						),
					)
				}
				return { json: parsed.value as object }
			}
			case 'data':
				return { data: body.slice().buffer }
			case 'wasm':
				return { wasm: body.slice().buffer }
			default:
				return yield* Effect.fail(
					new PublishBuildVerificationError(
						`an uploaded module has unknown kind "${kind}".`,
					),
				)
		}
	},
)

const readTargetModules = Effect.fn(
	'publish-offload.persist-uploaded.readTargetModules',
)(function* (input: {
	bucket: R2Bucket
	buildId: string
	uploaded: PublishBuildTargetEntry
}) {
	const modules: WorkerLoaderModules = {}
	for (const [path, entry] of Object.entries(input.uploaded.modules)) {
		modules[path] = yield* readModule({ ...input, entry })
	}
	return modules
})

type UploadedTargetBundle = Awaited<
	ReturnType<PublishedPackageArtifactBuilders['buildModuleBundle']>
>

/**
 * Serves each target its own verified upload. An export's `module` and
 * `importable-module` targets share an entry point, so match the bundle kind
 * as well, or the importable slot gets the callable (default-only) bundle.
 */
export function createUploadedTargetBuilders(
	prepared: ReadonlyMap<
		PublishedPackageArtifactBuildTarget,
		UploadedTargetBundle
	>,
): PublishedPackageArtifactBuilders {
	const fromUpload =
		(bundleKind: PublishedPackageArtifactBuildTarget['bundleKind']) =>
		({ entryPoint }: { entryPoint: string }) =>
			runEdge(
				Effect.gen(function* () {
					for (const [target, bundle] of prepared) {
						if (
							target.bundleKind === bundleKind &&
							target.entryPoint === entryPoint
						) {
							return bundle
						}
					}
					return yield* Effect.fail(
						new PublishBuildVerificationError(
							`no verified ${bundleKind} upload for "${entryPoint}".`,
						),
					)
				}),
			)
	return {
		buildAppBundle: fromUpload('app'),
		buildAppClientBundle: fromUpload('app-client'),
		buildModuleBundle: fromUpload('module'),
		buildImportableModuleBundle: fromUpload('importable-module'),
	}
}

/** The org flag publish checks apply to `.wasm` imports, for uploaded builds. */
const assertUploadedWasmAllowed = Effect.fn(
	'publish-offload.persist-uploaded.assertUploadedWasmAllowed',
)(function* (input: {
	modules: WorkerLoaderModules
	isAllowed: () => Effect.Effect<boolean, unknown>
}) {
	const wasmPath = Object.entries(input.modules).find(
		([, module]) => typeof module !== 'string' && module.wasm !== undefined,
	)?.[0]
	if (wasmPath && !(yield* input.isAllowed())) {
		return yield* Effect.fail(
			new PublishBuildVerificationError(
				`"${wasmPath}" is WebAssembly, which needs WebAssembly support (early access) for this package's org.`,
			),
		)
	}
})

/**
 * Publish offload commit step, run on the RepoSession that owns the publish:
 * verify the sealed upload against the pushed commit, link the Kody
 * packages it imports (6C), then write every target the same way a rebuild
 * does (one KV value per target, then the batched D1 rows). Nothing is built
 * here, but verification, linking and writes still use Kody compute. The caller
 * advances `serving_commit` only after this returns ok.
 */
export const persistUploadedPublishBuild = Effect.fn(
	'publish-offload.persist-uploaded.persistUploadedPublishBuild',
)(function* (input: {
	env: Env
	buildId: string
	baseUrl: string
	userId: string
	source: EntitySourceRow
	savedPackage: SavedPackageRecord
	publishedCommit: string
	sourceFiles: Record<string, string>
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	onLinkedArtifact?: (artifact: {
		path: string
		bytes: number
	}) => Promise<void> | Effect.Effect<void, unknown>
}): Effect.fn.Return<PersistUploadedPublishBuildResult, unknown> {
	const db = input.env.APP_DB
	const reject = (message: string) =>
		Effect.gen(function* () {
			yield* finishPublishBuild({
				db,
				buildId: input.buildId,
				status: 'rejected',
				message,
			}).pipe(
				Effect.catch((error) => {
					// The publish is refused either way; the row stays sealed until expiry.
					reportHandledError('publish_builds.finish_rejected', error)
					return Effect.void
				}),
			)
			return {
				ok: false as const,
				message: `Publish build rejected: ${message}`,
			}
		})
	// Wall time per step: the clock only advances at I/O, so a step that
	// does no I/O is counted with the next one that does.
	let stepStartedAt = yield* Clock.currentTimeMillis
	const stepMs: Record<string, number> = {}
	const endStep = (step: string) =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			stepMs[step] = (stepMs[step] ?? 0) + (now - stepStartedAt)
			stepStartedAt = now
			// Logged as it goes: a CPU limit reset loses anything held for later.
			console.info(
				JSON.stringify({
					event: 'publish_upload_persist_step',
					sourceId: input.source.id,
					buildId: input.buildId,
					step,
					totalMs: stepMs[step],
				}),
			)
		})
	const persistExit = yield* Effect.exit(
		Effect.gen(function* () {
			const row = yield* getPublishBuild(db, input.buildId)
			const stored = row
				? yield* readPublishBuildDocument({
						bucket: input.env.REPO_SESSION_BLOBS,
						row,
					})
				: ({ kind: 'missing' } as const)
			if (stored.kind === 'invalid_json') {
				return yield* reject('the sealed build document is not valid JSON.')
			}
			const decoded =
				stored.kind === 'ok'
					? decodeUntrusted(publishBuildDocumentSchema, stored.value)
					: null
			if (decoded?.kind === 'invalid_shape') {
				return yield* reject(
					`the sealed build document is malformed: ${decoded.message}`,
				)
			}
			const document = decoded?.value
			if (
				!row ||
				!document ||
				row.source_id !== input.source.id ||
				row.commit_sha !== input.publishedCommit ||
				document.commit !== input.publishedCommit
			) {
				return yield* reject('the sealed build does not match this publish.')
			}
			yield* Effect.try({
				try: () => assertSupportedBuilderVersion(document),
				catch: (error) => error,
			})
			yield* verifySourceManifest({
				serverFiles: input.sourceFiles,
				claimed: document.files,
			})
			yield* endStep('verify-source')
			const matched = yield* Effect.try({
				try: () =>
					matchUploadedTargets({
						expected: input.targets,
						uploaded: document.targets,
					}),
				catch: (error) => error,
			})
			const ownPackageId = input.savedPackage.id
			let wasmAllowed: boolean | undefined
			const isWasmAllowed = () =>
				wasmAllowed !== undefined
					? Effect.succeed(wasmAllowed)
					: isPackageWasmModulesEnabledForOwner(
							input.env.APP_DB,
							input.userId,
						).pipe(
							// effect-migration: needs packages/worker/src/package-runtime/package-wasm-flag.ts:isPackageWasmModulesEnabledForOwner yield the converted flag lookup and handle its failure
							Effect.flatMap((allowed) =>
								(Effect.isEffect(allowed)
									? allowed
									: Effect.succeed(allowed)
								).pipe(
									recoverThrown((error) =>
										Effect.sync(() => {
											reportHandledError('package_wasm_modules_flag', error)
											return false
										}),
									),
								),
							),
							Effect.tap((allowed) =>
								Effect.sync(() => {
									wasmAllowed = allowed
								}),
							),
						)
			const bucket = input.env.REPO_SESSION_BLOBS
			const prepared = new Map<
				PublishedPackageArtifactBuildTarget,
				Awaited<
					ReturnType<PublishedPackageArtifactBuilders['buildModuleBundle']>
				>
			>()
			// One parse per module and one load per Kody dependency for the whole
			// build, instead of once per target (about 100 targets on big packages).
			const importNodesCache: ModuleImportNodesCache = new Map()
			const loadedPackages = new Map<string, LoadedDependencyPackage>()
			const artifactCache: LinkedDependencyArtifactCache = new Map()
			// Targets that share a build (an export and the jobs on its file) get
			// the first one's verified, linked upload; see createUploadedTargetBuilders.
			const linkedBuilds = new Map<string, PublishBuildTargetEntry>()
			for (const { target, uploaded } of matched) {
				const buildKey = publishedPackageArtifactBuildKey(target)
				const kept = linkedBuilds.get(buildKey)
				if (kept) {
					yield* Effect.try({
						try: () => assertSameBuildUploadMatches({ kept, uploaded }),
						catch: (error) => error,
					})
					continue
				}
				linkedBuilds.set(buildKey, uploaded)
				const dependencies =
					target.bundleKind === 'app-client'
						? []
						: // oxlint-disable-next-line kody-custom/require-outbound-deadline -- The Effect is bounded by the typed timeout below.
							yield* resolveKodyDependenciesForEntryPoint({
								env: input.env,
								baseUrl: input.baseUrl,
								userId: input.userId,
								sourceFiles: input.sourceFiles,
								entryPoint: target.entryPoint,
								importNodesCache,
								loadedPackages,
							}).pipe(
								Effect.timeoutOrElse({
									duration: publishBuildDependencyResolveDeadlineMs,
									orElse: () =>
										Effect.fail(
											new DeadlineExceededError(
												'publish_build.resolve_dependencies',
												publishBuildDependencyResolveDeadlineMs,
											),
										),
								}),
							)
				yield* endStep('resolve-dependencies')
				const linkedImports =
					target.bundleKind === 'app-client'
						? new Map<string, string>()
						: yield* collectLinkedPackageImports({
								sourceFiles: input.sourceFiles,
								entryPoint: target.entryPoint,
								importNodesCache,
							})
				const modules = yield* readTargetModules({
					bucket,
					buildId: input.buildId,
					uploaded,
				})
				yield* endStep('read-modules')
				yield* assertUploadedWasmAllowed({ modules, isAllowed: isWasmAllowed })
				const { referencedLinkedImports } = yield* verifyUploadedTargetModules({
					uploaded,
					modules,
					ownPackageId,
					linkedImports,
				})
				yield* endStep('verify-modules')
				const linked = yield* linkUploadedPackageImports({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					modules,
					linkedImports,
					referenced: referencedLinkedImports,
					artifactCache,
					onArtifact: input.onLinkedArtifact
						? (artifact) =>
								Effect.suspend(() => {
									const reported = input.onLinkedArtifact!(artifact)
									return Effect.isEffect(reported)
										? reported
										: outbound(
												'publish-offload.onLinkedArtifact',
												() => reported,
												{
													timeout: Duration.infinity,
												},
											).pipe(Effect.mapError(outboundCause))
								})
						: undefined,
				})
				yield* endStep('link-imports')
				prepared.set(target, {
					mainModule: uploaded.mainModule,
					modules: linked.modules,
					dependencies: mergePublishedArtifactDependencies({
						dependencies,
						publishedArtifactDependencies: linked.publishedArtifactDependencies,
					}),
				})
			}
			// oxlint-disable-next-line kody-custom/require-outbound-deadline -- The Effect is bounded by the typed timeout below.
			const results = yield* persistPublishedPackageArtifactTargets({
				env: input.env,
				userId: input.userId,
				source: {
					...input.source,
					published_commit: input.publishedCommit,
				},
				savedPackage: input.savedPackage,
				targets: input.targets,
				builtIn: { origin: row.origin, contextName: row.context_name },
				...createUploadedTargetBuilders(prepared),
			}).pipe(
				Effect.timeoutOrElse({
					duration: publishBuildArtifactWriteDeadlineMs,
					orElse: () =>
						Effect.fail(
							new DeadlineExceededError(
								'publish_build.write_artifacts',
								publishBuildArtifactWriteDeadlineMs,
							),
						),
				}),
			)
			yield* endStep('write-artifacts')
			const failed = results.filter((result) => !result.ok)
			if (failed.length > 0) {
				// Not a verification verdict: storage failed. Leave the build sealed
				// so the same upload can be committed again.
				return yield* Effect.fail(
					new Error(
						`Writing uploaded artifacts failed: ${failed.map((result) => getErrorMessage(result.error)).join('; ')}`,
						{ cause: failed[0]?.error },
					),
				)
			}
			yield* finishPublishBuild({
				db,
				buildId: input.buildId,
				status: 'committed',
			})
			return {
				ok: true as const,
				targetCount: matched.length,
			}
		}),
	)
	if (Exit.isFailure(persistExit)) {
		const reason = persistExit.cause.reasons[0]
		const error = reason && 'error' in reason ? reason.error : null
		if (error instanceof PublishBuildVerificationError) {
			return yield* reject(error.message)
		}
		return yield* Effect.failCause(persistExit.cause)
	}
	return persistExit.value
})
