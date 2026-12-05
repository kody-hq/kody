/**
 * Build publish targets in CLI or execution-context workerd using the cloud
 * artifact bundler. The upload keeps linked package imports as placeholders;
 * Kody resolves them when it commits the upload.
 *
 * The CLI bundles this as `dist/publish-builder.js`. It needs no registry
 * bindings and can emit server Wasm modules for Kody to validate on upload.
 */
import {
	buildPublishedPackageArtifactTargetBundle,
	memoizePublishedPackageArtifactBuilders,
} from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import type { SharedNpmModuleCache } from '#worker/package-runtime/shared-npm-modules.ts'
import { collectPublishedPackageArtifactTargets } from '#worker/package-runtime/package-artifact-targets.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import {
	collectPackageTypecheckTargets,
	runPackageTypecheckForSourceTree,
} from '#worker/repo/checks.ts'
import type { PublishBuildPlan } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import {
	hashWorkerLoaderModules,
	sha256Hex,
	workerLoaderModuleBytes,
} from './module-hashes.ts'
import { preparePublishBuildSourceTree } from './source-tree.ts'
import { publishBuilderVersion } from './types.ts'

export { publishBuilderVersion, sha256Hex, workerLoaderModuleBytes }

const offWorkerRegistryMessage =
	'The publish builder tried to read the Kody registry, which builds made outside Kody cloud never do. Update the Kody CLI and try again.'

function offWorkerEnv(): Env {
	const refuse = () => {
		throw new Error(offWorkerRegistryMessage)
	}
	return new Proxy({} as Env, {
		get: (_target, key) =>
			key === 'then'
				? undefined
				: new Proxy(refuse, { get: refuse, apply: refuse }),
	})
}

function fromBase64(base64: string) {
	const binary = atob(base64)
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

type BuildPublishTargetsInput = {
	files: Array<{ path: string; base64: string }>
	sourceRoot?: string
	manifestPath?: string
	plan?: PublishBuildPlan
	rootPackageId: string
	userId: string
	baseUrl: string
}

async function runPublishBuildTargets(
	input: BuildPublishTargetsInput,
	hooks?: {
		onFiles?: (
			files: Awaited<
				ReturnType<typeof preparePublishBuildSourceTree>
			>['manifest'],
		) => void
		onTarget?: (entry: {
			target: ReturnType<typeof collectPublishedPackageArtifactTargets>[number]
			mainModule: string
			modules: Awaited<
				ReturnType<typeof buildPublishedPackageArtifactTargetBundle>
			>['modules']
		}) => void
	},
) {
	const files = input.files.map((file) => ({
		path: file.path,
		bytes: fromBase64(file.base64),
	}))
	const tree = await preparePublishBuildSourceTree({
		files,
		sourceRoot: input.sourceRoot ?? '/',
	})
	const manifestPath = input.manifestPath ?? 'package.json'
	const manifestSource = tree.sourceFiles[manifestPath]
	if (typeof manifestSource !== 'string') {
		throw new Error(`${manifestPath} is missing from the build tree.`)
	}
	const sourceFiles = tree.sourceFiles
	let targets: PublishBuildPlan['artifactTargets']
	let typecheckTargets: PublishBuildPlan['typecheckTargets']
	let rootManifest: AuthoredPackageJson | undefined
	if (input.plan) {
		const bytes = files.find((file) => file.path === manifestPath)?.bytes
		if (!bytes || (await sha256Hex(bytes)) !== input.plan.manifestSha256) {
			throw new Error(
				`${manifestPath} does not match the server's publish build plan.`,
			)
		}
		targets = input.plan.artifactTargets
		typecheckTargets = input.plan.typecheckTargets
		rootManifest = input.plan.rootManifest as AuthoredPackageJson
		if (!rootManifest) {
			throw new Error(
				'The server publish build plan is missing the root manifest.',
			)
		}
	} else {
		const manifest = parseAuthoredPackageJson({ content: manifestSource })
		targets = collectPublishedPackageArtifactTargets(manifest)
		typecheckTargets = collectPackageTypecheckTargets(manifest)
	}
	const typecheck = await runPackageTypecheckForSourceTree({
		sourceFiles,
		targets: typecheckTargets,
		rootManifest,
	})
	if (!typecheck.ok) {
		throw new Error(`Typecheck failed:\n${typecheck.message}`)
	}
	hooks?.onFiles?.(tree.manifest)
	const {
		buildKodyAppBundle,
		buildKodyAppClientBundle,
		buildKodyModuleBundle,
		buildKodyImportableModuleBundle,
	} = await import('#worker/package-runtime/module-graph.ts')
	const shared = {
		env: offWorkerEnv(),
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles,
		rootManifest,
		rootPackageId: input.rootPackageId,
		prepareCache: new Map(),
		linkKodyPackageImports: true,
		sharedModules: new Map() as SharedNpmModuleCache,
	}
	const builders = memoizePublishedPackageArtifactBuilders({
		buildAppBundle: async ({ entryPoint }: { entryPoint: string }) =>
			await buildKodyAppBundle({ ...shared, entryPoint, cacheKey: null }),
		buildAppClientBundle: async ({ entryPoint }: { entryPoint: string }) =>
			await buildKodyAppClientBundle({
				env: shared.env,
				sourceFiles,
				rootManifest,
				entryPoint,
			}),
		buildModuleBundle: async ({ entryPoint }: { entryPoint: string }) =>
			await buildKodyModuleBundle({ ...shared, entryPoint }),
		buildImportableModuleBundle: async ({
			entryPoint,
		}: {
			entryPoint: string
		}) => await buildKodyImportableModuleBundle({ ...shared, entryPoint }),
	})
	const built = []
	for (const target of targets) {
		const bundle = await buildPublishedPackageArtifactTargetBundle({
			...builders,
			target,
		})
		if (hooks?.onTarget) {
			hooks.onTarget({
				target,
				mainModule: bundle.mainModule,
				modules: bundle.modules,
			})
		} else {
			built.push({
				target,
				mainModule: bundle.mainModule,
				modules: bundle.modules,
				moduleHashes: await hashWorkerLoaderModules(bundle.modules),
			})
		}
	}
	return { files: tree.manifest, targets: built }
}

/**
 * Builds the commit's raw blobs (repo-root paths) the way the server
 * rebuilds its snapshot of them, and returns the file manifest the server
 * checks that snapshot against.
 */
export async function buildPublishTargets(input: BuildPublishTargetsInput) {
	return await runPublishBuildTargets(input)
}

function toBase64(bytes: Uint8Array) {
	let binary = ''
	for (let index = 0; index < bytes.byteLength; index += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
	}
	return btoa(binary)
}

/**
 * The bundler only runs inside workerd, so the CLI serves this module from a
 * local workerd and POSTs the tree here. Streams NDJSON lines as targets finish
 * so HTTP headers arrive immediately (avoiding client header timeouts on large
 * packages) and workerd does not buffer every built target in memory at once.
 * Each module comes back as the same tagged bytes the server hashes
 * (`workerLoaderModuleBytes`).
 */
export default {
	async fetch(request: Request) {
		let input: BuildPublishTargetsInput
		try {
			input = (await request.json()) as BuildPublishTargetsInput
		} catch (error) {
			return builderErrorResponse(error)
		}
		const encoder = new TextEncoder()
		const stream = new ReadableStream<Uint8Array>({
			async start(controller) {
				const emit = (payload: Record<string, unknown>) => {
					controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`))
				}
				try {
					await runPublishBuildTargets(input, {
						onFiles: (files) => {
							emit({
								type: 'files',
								builderVersion: publishBuilderVersion,
								files,
							})
						},
						onTarget: (entry) => {
							emit({
								type: 'target',
								target: entry.target,
								mainModule: entry.mainModule,
								modules: Object.fromEntries(
									Object.entries(entry.modules).map(([path, module]) => [
										path,
										toBase64(workerLoaderModuleBytes(module)),
									]),
								),
							})
						},
					})
					emit({ type: 'done' })
				} catch (error) {
					emit(builderErrorFailure(error))
				} finally {
					controller.close()
				}
			},
		})
		return new Response(stream, {
			headers: { 'content-type': 'application/x-ndjson' },
		})
	},
}

function builderErrorFailure(error: unknown) {
	return {
		type: 'error' as const,
		ok: false as const,
		message: error instanceof Error ? error.message : String(error),
	}
}

function builderErrorResponse(error: unknown) {
	return Response.json(builderErrorFailure(error))
}
