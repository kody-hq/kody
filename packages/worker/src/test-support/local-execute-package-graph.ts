import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { WorkerLoaderModule } from '#worker/worker-loader-types.ts'
import {
	runIsolatedLocalExecutePackageGraphServe,
	type IsolatedLocalExecutePackageGraphServeRequest,
} from '#worker/package-runtime/isolated-local-execute-package-graph.ts'
import { createMemoryKvNamespace } from './memory-kv.ts'
import {
	buildUnsignedLocalExecutePackageGraph,
	signLocalExecutePackageGraph,
} from '#worker/package-runtime/local-execute-package-graph.ts'

/** Build and sign a package graph in-process, as the isolated builder does. */
export async function buildLocalExecutePackageGraph(input: {
	env: Env
	baseUrl: string
	userId: string
	actorUserId: string | null
	code: string
}) {
	const graph = await buildUnsignedLocalExecutePackageGraph(input)
	return await signLocalExecutePackageGraph({
		env: input.env,
		graph,
		subject: { org: input.userId, actor: input.actorUserId },
	})
}

/**
 * Give an Open API test env the package graph builder's bindings: an
 * in-memory `BUNDLE_ARTIFACTS_KV` and a `REPO_SESSION` whose every instance
 * runs the isolated graph server in-process behind a structured-clone boundary,
 * like Durable Object RPC.
 */
export function addInProcessPackageGraphIsolates(env: Env) {
	const isolateNames: Array<string> = []
	Object.assign(env, {
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		REPO_SESSION: {
			idFromName(name: string) {
				isolateNames.push(name)
				return name
			},
			get() {
				return {
					async serveIsolatedLocalExecutePackageGraph(
						input: IsolatedLocalExecutePackageGraphServeRequest,
					) {
						return await runIsolatedLocalExecutePackageGraphServe(
							env,
							structuredClone(input),
						)
					},
				}
			},
		},
	})
	return { isolateNames }
}

export const graphInput = {
	env: {
		APP_DB: {},
		REPO_SESSION: {},
		SECRET_STORE_KEY: 'test-secret-store-key',
	} as unknown as Env,
	baseUrl: 'https://heykody.dev',
	userId: ownerIdFromStored('user-1'),
	actorUserId: 'actor-1',
}

const examplePackage = {
	name: '@kentcdodds/example-package',
	kodyId: 'example-package',
}

export function makeLoadedSource(input: {
	exports: Record<string, string>
	files: Record<string, string>
	publishedCommit?: string | null
	dependencies?: Record<string, string>
}) {
	const packageJson = JSON.stringify({
		name: examplePackage.name,
		exports: input.exports,
		...(input.dependencies ? { dependencies: input.dependencies } : {}),
		kody: { id: examplePackage.kodyId, description: 'Example package' },
	})
	return {
		source: {
			id: 'source-1',
			published_commit: input.publishedCommit ?? 'commit-1',
		},
		manifest: {
			name: examplePackage.name,
			exports: input.exports,
			kody: { id: examplePackage.kodyId, description: 'Example package' },
			...(input.dependencies ? { dependencies: input.dependencies } : {}),
		},
		files: {
			'package.json': packageJson,
			...input.files,
		},
	}
}

export function makeArtifactHit(input: {
	artifactName: string
	entryPoint: string
	mainModule: string
	modules: Record<string, WorkerLoaderModule>
}) {
	return {
		row: { id: `artifact-${input.artifactName}` },
		artifact: {
			version: 1,
			kind: 'importable-module' as const,
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
			artifactName: input.artifactName,
			entryPoint: input.entryPoint,
			mainModule: input.mainModule,
			modules: input.modules,
			dependencies: [],
			packageContext: {
				packageId: 'pkg-1',
				kodyId: examplePackage.kodyId,
				sourceId: 'source-1',
			},
			createdAt: '2026-05-01T00:00:00.000Z',
		},
	}
}
