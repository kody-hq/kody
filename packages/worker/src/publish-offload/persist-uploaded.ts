import { resolveWorkspaceSourceFilePath } from '#worker/package-runtime/module-graph-paths.ts'
import {
	assetBuildDirectory,
	assertGeneratedAssetPath,
	maxGeneratedAssetBytes,
	maxRepoSourceFileBytes,
} from '@kody-internal/shared/publish-assets.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { buildProvidersEnabled } from './flag.ts'
import { sha256Hex } from './module-hashes.ts'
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
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'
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
	finishPublishBuild,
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
			async () => {
				const object = await input.bucket.get(
					publishBuildBlobKey(input.buildId, chunk),
				)
				return object ? new Uint8Array(await object.arrayBuffer()) : null
			},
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

async function rejectUpload(input: {
	db: D1Database
	buildId: string
	message: string
}): Promise<RejectedUpload> {
	try {
		await finishPublishBuild({
			db: input.db,
			buildId: input.buildId,
			status: 'rejected',
			message: input.message,
		})
	} catch (error) {
		// The publish is refused either way; the row stays sealed until expiry.
		reportHandledError('publish_builds.finish_rejected', error)
	}
	return {
		ok: false,
		message: `Publish build rejected: ${input.message}`,
	}
}

/** The sealed build row and document for this publish, or why not. */
async function loadSealedUpload(input: {
	env: Env
	buildId: string
	source: EntitySourceRow
	publishedCommit: string
}) {
	const row = await getPublishBuild(input.env.APP_DB, input.buildId)
	const stored = row
		? await readPublishBuildDocument({
				bucket: input.env.REPO_SESSION_BLOBS,
				row,
			})
		: ({ kind: 'missing' } as const)
	if (stored.kind === 'invalid_json') {
		throw new PublishBuildVerificationError(
			'the sealed build document is not valid JSON.',
		)
	}
	const decoded =
		stored.kind === 'ok'
			? decodeUntrusted(publishBuildDocumentSchema, stored.value)
			: null
	if (decoded?.kind === 'invalid_shape') {
		throw new PublishBuildVerificationError(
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
		throw new PublishBuildVerificationError(
			'the sealed build does not match this publish.',
		)
	}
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
		const { document } = await loadSealedUpload(input)
		await verifySourceManifest({
			serverFiles: input.sourceFiles,
			claimed: document.files,
		})
		if (document.assets?.length) {
			const generated = new Set(document.assets.map((asset) => asset.path))
			for (const target of input.targets) {
				const entry = resolveWorkspaceSourceFilePath({
					files: input.sourceFiles,
					path: target.entryPoint,
				})
				if (
					!entry ||
					!Object.hasOwn(input.sourceFiles, entry) ||
					generated.has(entry)
				)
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
			return await rejectUpload({
				db: input.env.APP_DB,
				buildId: input.buildId,
				message: error.message,
			})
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
 * build stays sealed on successful batches and storage errors; verification
 * errors reject it. Finalize commits the build after every batch is stored.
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
	| RejectedUpload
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
		if (error instanceof PublishBuildVerificationError) {
			return await rejectUpload({
				db: input.env.APP_DB,
				buildId: input.buildId,
				message: error.message,
			})
		}
		throw error
	}
}

// Attach public output before normal publish checks and snapshot storage.
// The later manifest check compares the builder's entire tree against this one.
export async function addUploadedAssets(
	input: Parameters<typeof loadSealedUpload>[0] & {
		files: Record<string, string>
	},
) {
	const manifest = input.files['package.json']
	if (!manifest) return
	const directory = assetBuildDirectory(manifest)
	if (!directory) return
	const { row, document } = await loadSealedUpload(input)
	if (
		(row.origin !== 'context' && row.origin !== 'provider') ||
		!(await buildProvidersEnabled(
			input.env.APP_DB,
			row.requester_user_id,
			row.org_id,
		)) ||
		(row.status !== 'sealed' && row.status !== 'committed') ||
		(!document.assets?.length && !(row.assets_sealed && row.assets_digest))
	) {
		throw new PublishBuildVerificationError(
			'Publish this package on a build context that supports kody:build-assets.',
		)
	}
	if (
		Object.keys(input.files).some(
			(path) => path === directory || path.startsWith(directory + '/'),
		)
	) {
		throw new PublishBuildVerificationError(
			'The generated assets directory must be empty in Git.',
		)
	}
	if (row.assets_sealed && row.assets_digest) {
		if (document.assets?.length)
			throw new PublishBuildVerificationError(
				'A build cannot supply both private and snapshot assets.',
			)
		// The private manifest is checked against the declaration by external-publish.
		// Only committed source belongs in the snapshot and source hash list.
		await verifySourceManifest({
			serverFiles: input.files,
			claimed: document.files,
		})
		return
	}
	const generated: Record<string, string> = {}
	let total = 0
	for (const entry of document.assets ?? []) {
		assertGeneratedAssetPath(directory, entry.path)
		if (entry.size > maxRepoSourceFileBytes)
			throw new PublishBuildVerificationError(
				'A generated file exceeds 10 MiB.',
			)
		total += entry.size
		if (
			total > maxGeneratedAssetBytes ||
			Object.hasOwn(generated, entry.path)
		) {
			throw new PublishBuildVerificationError(
				'Generated assets exceed 16 MiB or repeat a path.',
			)
		}
		const bytes = await readBlob({
			bucket: input.env.REPO_SESSION_BLOBS,
			buildId: input.buildId,
			entry,
		})
		if (
			bytes.length !== entry.size ||
			(await sha256Hex(bytes)) !== entry.sha256
		) {
			throw new PublishBuildVerificationError(
				'Generated asset does not match its upload.',
			)
		}
		generated[entry.path] = bytesToSnapshotString(bytes, entry.path)
	}
	await verifySourceManifest({
		serverFiles: { ...input.files, ...generated },
		claimed: document.files,
	})
	Object.assign(input.files, generated)
}
