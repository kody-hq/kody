import { resolveWorkspaceSourceFilePath } from '#worker/package-runtime/module-graph-paths.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { assetBuildDirectory } from '@kody-internal/shared/publish-assets.ts'
import { retryR2PlatformErrors } from '@kody-internal/shared/r2-retry.ts'
import { buildProvidersEnabled } from './flag.ts'

import {
	publishedPackageArtifactBuildKey,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/package-artifact-targets.ts'
import {
	persistPublishedPackageArtifactTargets,
	type PersistPublishedPackageArtifactTargetResult,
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
import { isUserCodeError } from '#worker/user-code-error.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { parseJsonText } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { decodeUntrusted } from '#worker/decode-request-body.ts'
import { publishBuildDocumentSchema } from './document-schema.ts'
import {
	publishBuildArtifactWriteDeadlineMs,
	publishBuildDependencyResolveDeadlineMs,
	uploadedBuildPersistBatchBytes,
} from './policy.ts'
import {
	rejectPublishBuild,
	assertProviderRelease,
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
	PublishBuildModuleEntry,
	UploadedPublishBuildTarget,
	PublishBuildTargetEntry,
} from './types.ts'
import {
	assertSameBuildUploadMatches,
	assertSupportedBuilderVersion,
	matchUploadedTargets,
	PublishBuildVerificationError,
	selectUploadedTargets,
	verifySourceManifest,
	verifyUploadedTargetModules,
} from './verify.ts'

const decoder = new TextDecoder()

function uploadedTargetBytes(target: PublishBuildTargetEntry) {
	return Object.values(target.modules).reduce(
		(total, module) => total + module.size,
		0,
	)
}

async function readBlob(input: {
	bucket: R2Bucket
	buildId: string
	entry: PublishBuildModuleEntry
}) {
	const parts: Array<Uint8Array> = []
	let size = 0
	for (const chunk of input.entry.chunks) {
		const bytes = await withDeadline(
			{ label: 'publish_build_blob.get', timeoutMs: outboundTimeoutMs.r2 },
			(signal) =>
				retryR2PlatformErrors(
					async () => {
						const object = await input.bucket.get(
							publishBuildBlobKey(input.buildId, chunk),
						)
						return object ? new Uint8Array(await object.arrayBuffer()) : null
					},
					{ signal },
				),
		)
		if (!bytes) {
			throw new PublishBuildVerificationError(
				`chunk ${chunk.slice(0, 12)} was never uploaded (or expired); upload the build again.`,
			)
		}
		parts.push(bytes)
		size += bytes.byteLength
		if (size > input.entry.size) {
			throw new PublishBuildVerificationError(
				'an uploaded module is larger than its manifest size.',
			)
		}
	}
	if (parts.length === 1) return parts[0]!
	const joined = new Uint8Array(size)
	let offset = 0
	for (const part of parts) {
		joined.set(part, offset)
		offset += part.byteLength
	}
	return joined
}
async function readModule(input: Parameters<typeof readBlob>[0]) {
	const joined = await readBlob(input)
	// Mirrors workerLoaderModuleBytes: `<kind>\0<content>`.
	const separator = joined.indexOf(0)
	if (separator < 0) {
		throw new PublishBuildVerificationError(
			'an uploaded module has no kind tag.',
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
				throw new PublishBuildVerificationError(
					'an uploaded JSON module is not valid JSON.',
				)
			}
			return { json: parsed.value as object }
		}
		case 'data':
			return { data: body.slice().buffer }
		case 'wasm':
			return { wasm: body.slice().buffer }
		default:
			throw new PublishBuildVerificationError(
				`an uploaded module has unknown kind "${kind}".`,
			)
	}
}

async function readTargetModules(input: {
	bucket: R2Bucket
	buildId: string
	uploaded: PublishBuildTargetEntry
}) {
	const modules: WorkerLoaderModules = {}
	for (const [path, entry] of Object.entries(input.uploaded.modules)) {
		modules[path] = await readModule({ ...input, entry })
	}
	return modules
}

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
		async ({ entryPoint }: { entryPoint: string }) => {
			for (const [target, bundle] of prepared) {
				if (
					target.bundleKind === bundleKind &&
					target.entryPoint === entryPoint
				) {
					return bundle
				}
			}
			throw new PublishBuildVerificationError(
				`no verified ${bundleKind} upload for "${entryPoint}".`,
			)
		}
	return {
		buildAppBundle: fromUpload('app'),
		buildAppClientBundle: fromUpload('app-client'),
		buildModuleBundle: fromUpload('module'),
		buildImportableModuleBundle: fromUpload('importable-module'),
	}
}

type RejectedUpload = { ok: false; message: string }

function rejectedUpload(reason: string) {
	return {
		ok: false,
		message: `Publish build rejected: ${reason}`,
		uploadRejection: reason,
	} as const
}

/** The sealed build row and document for this publish, or why not. */
async function loadSealedUpload(input: {
	env: Env
	buildId: string
	source: EntitySourceRow
	publishedCommit: string
}) {
	const row = await getPublishBuild(input.env.APP_DB, input.buildId)
	if (!row) throw new Error('The admitted publish build row is missing.')
	if (row.status !== 'sealed' && row.status !== 'committed')
		throw new Error(
			`The admitted publish build has unexpected status "${row.status}".`,
		)
	if (
		row.source_id !== input.source.id ||
		row.commit_sha !== input.publishedCommit
	) {
		throw new Error(
			'The admitted publish build row does not match the source and commit.',
		)
	}
	const stored = await readPublishBuildDocument({
		bucket: input.env.REPO_SESSION_BLOBS,
		row,
	})
	if (stored.kind === 'missing')
		throw new Error('The sealed build document is missing from storage.')
	if (stored.kind === 'invalid_json') {
		throw new Error('The stored sealed build document is not valid JSON.')
	}
	const decoded = decodeUntrusted(publishBuildDocumentSchema, stored.value)
	if (decoded.kind === 'invalid_shape') {
		throw new Error(
			`The stored sealed build document is malformed: ${decoded.message}`,
		)
	}
	const document = decoded.value
	if (document.commit !== row.commit_sha)
		throw new Error(
			'The stored sealed build document is for a different commit than its build row.',
		)
	if (row.origin === 'provider')
		await assertProviderRelease(input.env.APP_DB, row)
	assertSupportedBuilderVersion(document)
	return { row, document }
}

/** Wall time per step, logged as it goes: a CPU limit reset loses anything held. */
function createStepLog(input: {
	sourceId: string
	buildId: string
	batch?: { targets: number; uploadedBytes: number }
}) {
	// The clock only advances at I/O, so a step that does no I/O is counted
	// with the next one that does.
	let stepStartedAt = Date.now()
	const stepMs: Record<string, number> = {}
	return (step: string) => {
		const now = Date.now()
		stepMs[step] = (stepMs[step] ?? 0) + (now - stepStartedAt)
		stepStartedAt = now
		console.info(
			JSON.stringify({
				event: 'publish_upload_persist_step',
				sourceId: input.sourceId,
				buildId: input.buildId,
				step,
				totalMs: stepMs[step],
				...input.batch,
			}),
		)
	}
}

/**
 * Publish offload commit, first step, run once on the RepoSession that owns
 * the publish: check the sealed upload against the pushed commit (the file
 * manifest and the target list). It reads no module bytes. The targets are
 * then stored in bounded batches by
 * {@link persistUploadedPublishBuildTargets}.
 */
export async function verifyUploadedPublishBuild(input: {
	env: Env
	buildId: string
	userId: string
	source: EntitySourceRow
	publishedCommit: string
	sourceFiles: Record<string, string>
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
}): Promise<
	{ ok: true; targets: Array<UploadedPublishBuildTarget> } | RejectedUpload
> {
	const log = createStepLog({
		sourceId: input.source.id,
		buildId: input.buildId,
	})
	try {
		const { row, document } = await loadSealedUpload(input)
		await verifySourceManifest({
			serverFiles: input.sourceFiles,
			claimed: document.files,
		})
		if (row.assets_sealed) {
			for (const target of input.targets) {
				const entry = resolveWorkspaceSourceFilePath({
					files: input.sourceFiles,
					path: target.entryPoint,
				})
				if (!entry || !Object.hasOwn(input.sourceFiles, entry))
					throw new PublishBuildVerificationError(
						'Executable entry points must be tracked in the pushed commit.',
					)
			}
		}
		const matched = matchUploadedTargets({
			expected: input.targets,
			uploaded: document.targets,
		})
		const kept = new Map<string, PublishBuildTargetEntry>()
		for (const { target, uploaded } of matched) {
			const buildKey = publishedPackageArtifactBuildKey(target)
			const first = kept.get(buildKey)
			if (first) assertSameBuildUploadMatches({ kept: first, uploaded })
			else kept.set(buildKey, uploaded)
		}
		log('verify-source')
		return {
			ok: true,
			targets: matched.map(({ target, uploaded }) => ({
				target,
				uploadedBytes: uploadedTargetBytes(uploaded),
			})),
		}
	} catch (error) {
		if (error instanceof PublishBuildVerificationError) {
			await rejectPublishBuild({
				db: input.env.APP_DB,
				buildId: input.buildId,
				message: error.message,
			})
			return { ok: false, message: rejectedUpload(error.message).message }
		}
		throw error
	}
}

/**
 * Publish offload commit, one batch: read, verify, and link the uploaded
 * modules of `targets` (one bounded batch of the build), then write them
 * the way a rebuild does
 * (the batched D1 identity rows, then one KV value per target). Each batch
 * runs in its own throwaway isolate and has its own dependency caches. The
 * build stays sealed until the publisher settles the outcome of the batches.
 */
export async function persistUploadedPublishBuildTargets(input: {
	env: Env
	buildId: string
	baseUrl: string
	userId: string
	source: EntitySourceRow
	savedPackage: SavedPackageRecord
	publishedCommit: string
	sourceFiles: Record<string, string>
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
}): Promise<
	| { ok: true; results: Array<PersistPublishedPackageArtifactTargetResult> }
	| { ok: false; retrySmallerBatch: true }
	| ReturnType<typeof rejectedUpload>
> {
	try {
		const { row, document } = await loadSealedUpload(input)
		const matched = selectUploadedTargets({
			expected: input.targets,
			uploaded: document.targets,
		})
		const log = createStepLog({
			sourceId: input.source.id,
			buildId: input.buildId,
			batch: {
				targets: matched.length,
				uploadedBytes: matched.reduce(
					(total, { uploaded }) => total + uploadedTargetBytes(uploaded),
					0,
				),
			},
		})
		const ownPackageId = input.savedPackage.id
		const bucket = input.env.REPO_SESSION_BLOBS
		const prepared = new Map<
			PublishedPackageArtifactBuildTarget,
			UploadedTargetBundle
		>()
		// One parse per module and one load per Kody dependency for the batch.
		const importNodesCache: ModuleImportNodesCache = new Map()
		const loadedPackages = new Map<string, LoadedDependencyPackage>()
		const artifactCache: LinkedDependencyArtifactCache = new Map()
		const targetCountByBuild = new Map<string, number>()
		for (const { target } of matched) {
			const key = publishedPackageArtifactBuildKey(target)
			targetCountByBuild.set(key, (targetCountByBuild.get(key) ?? 0) + 1)
		}
		let batchBytes = 0
		// Targets that share a build (an export and the jobs on its file) are
		// kept in one batch and get the first one's verified, linked upload.
		const linkedBuilds = new Map<string, PublishBuildTargetEntry>()
		for (const { target, uploaded } of matched) {
			const buildKey = publishedPackageArtifactBuildKey(target)
			const kept = linkedBuilds.get(buildKey)
			if (kept) {
				assertSameBuildUploadMatches({ kept, uploaded })
				continue
			}
			linkedBuilds.set(buildKey, uploaded)
			const dependencies =
				target.bundleKind === 'app-client'
					? []
					: await withDeadline(
							{
								label: 'publish_build.resolve_dependencies',
								timeoutMs: publishBuildDependencyResolveDeadlineMs,
							},
							() =>
								resolveKodyDependenciesForEntryPoint({
									env: input.env,
									baseUrl: input.baseUrl,
									userId: input.userId,
									sourceFiles: input.sourceFiles,
									entryPoint: target.entryPoint,
									manifestPath: input.source.manifest_path,
									importNodesCache,
									loadedPackages,
								}),
						)
			log('resolve-dependencies')
			const linkedImports =
				target.bundleKind === 'app-client'
					? new Map<string, string>()
					: await collectLinkedPackageImports({
							sourceFiles: input.sourceFiles,
							entryPoint: target.entryPoint,
							manifestPath: input.source.manifest_path,
							importNodesCache,
						})
			const modules = await readTargetModules({
				bucket,
				buildId: input.buildId,
				uploaded,
			})
			log('read-modules')
			const { referencedLinkedImports } = await verifyUploadedTargetModules({
				uploaded,
				modules,
				ownPackageId,
				linkedImports,
			})
			log('verify-modules')
			const linked = await linkUploadedPackageImports({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				modules,
				linkedImports,
				referenced: referencedLinkedImports,
				artifactCache,
			})
			log('link-imports')
			// Each target serializes its own artifact, even when the linked
			// modules or the entire prepared build are shared in memory.
			batchBytes +=
				(uploadedTargetBytes(uploaded) + linked.linkedBytes) *
				targetCountByBuild.get(buildKey)!
			if (
				targetCountByBuild.size > 1 &&
				batchBytes > uploadedBuildPersistBatchBytes
			) {
				return { ok: false, retrySmallerBatch: true }
			}
			prepared.set(target, {
				mainModule: uploaded.mainModule,
				modules: linked.modules,
				dependencies: mergePublishedArtifactDependencies({
					dependencies,
					publishedArtifactDependencies: linked.publishedArtifactDependencies,
				}),
				...(referencedLinkedImports.size === linkedImports.size && {
					credentialImports: linked.credentialImports,
				}),
			})
		}
		const results = await withDeadline(
			{
				label: 'publish_build.write_artifacts',
				timeoutMs: publishBuildArtifactWriteDeadlineMs,
			},
			() =>
				persistPublishedPackageArtifactTargets({
					env: input.env,
					userId: input.userId,
					source: { ...input.source, published_commit: input.publishedCommit },
					savedPackage: input.savedPackage,
					targets: input.targets,
					builtIn: { origin: row.origin, contextName: row.context_name },
					...createUploadedTargetBuilders(prepared),
				}),
		)
		log('write-artifacts')
		return { ok: true, results }
	} catch (error) {
		if (
			error instanceof Error &&
			(error instanceof PublishBuildVerificationError || isUserCodeError(error))
		) {
			return rejectedUpload(error.message)
		}
		throw error
	}
}

// A generated release must be sealed on the same ticket as the source bundle.
export async function verifyUploadedAssets(
	input: Omit<Parameters<typeof loadSealedUpload>[0], 'buildId'> & {
		buildId: string | undefined
		files: Record<string, string>
	},
) {
	const manifest = input.files['package.json']
	if (!manifest) return
	let directory: string | null
	try {
		directory = assetBuildDirectory(manifest)
	} catch (error) {
		throw new McpCallerError(
			error instanceof SyntaxError
				? 'Fix the invalid JSON in package.json and publish again.'
				: 'kody:build-assets needs a build script and a dedicated kody.app.assets directory in package.json.',
			{ cause: error },
		)
	}
	if (!directory) return
	if (!input.buildId)
		throw new McpCallerError(
			'This package needs generated assets. Protected merges and preview promotion cannot generate them. Publish the commit with an approved build provider or --build context.',
		)
	try {
		const { row, document } = await loadSealedUpload({
			...input,
			buildId: input.buildId,
		})
		if (row.origin !== 'context' && row.origin !== 'provider')
			throw new McpCallerError(
				'This upload is not from a build context or provider. Publish with an approved build provider or --build context to run kody:build-assets.',
			)
		if (
			!(await buildProvidersEnabled(
				input.env.APP_DB,
				row.requester_user_id,
				row.org_id,
			))
		)
			throw new McpCallerError(
				'Build providers are not enabled for this publisher and org. Enable build providers for this org before publishing generated assets.',
			)
		if (!row.assets_sealed)
			throw new Error(
				'The generated assets were not sealed before the publish build was sealed.',
			)
		if (!row.assets_digest)
			throw new Error('The sealed generated assets have no recorded digest.')
		if (
			Object.keys(input.files).some(
				(path) => path === directory || path.startsWith(directory + '/'),
			)
		)
			throw new McpCallerError(
				'The generated assets directory must be empty in Git. Remove the generated files from the commit and publish again.',
			)
		await verifySourceManifest({
			serverFiles: input.files,
			claimed: document.files,
		})
	} catch (error) {
		if (error instanceof PublishBuildVerificationError)
			throw new McpCallerError(error.message, { cause: error })
		throw error
	}
}
