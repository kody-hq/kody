import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import {
	publishBuildBlobKey,
	publishBuildDocumentKey,
} from '#worker/publish-offload/store.ts'

export const privateAppDb = {
	prepare: () => ({
		bind: () => ({ run: async () => ({}), first: async () => null }),
	}),
}

export async function createAdoptedDeploymentEnv(
	savedPackage: ReturnType<typeof createFixture>['savedPackage'],
	expectIdentity: (actual: Array<string>, expected: Array<string>) => void,
): Promise<Partial<Env>> {
	const bytes = new TextEncoder().encode('<h1>Adopted</h1>')
	const hash = await sha256Hex(bytes)
	const document = JSON.stringify({
		version: 1,
		purpose: 'direct_assets',
		files: [{ path: 'index.html', size: bytes.length, chunks: [hash] }],
	})
	const deploymentDigest = await sha256Hex(document)
	const byKey = new Map([
		[
			publishBuildDocumentKey('build-1', deploymentDigest),
			new Response(document),
		],
		[publishBuildBlobKey('build-1', hash), new Response(bytes)],
	])
	return {
		APP_DB: {
			prepare: (sql: string) =>
				sql.includes('package_static_deployments')
					? {
							bind: (...args: Array<string>) => ({
								first: async () => {
									expectIdentity(args, [
										savedPackage.id,
										savedPackage.userId,
										savedPackage.sourceId,
									])
									return {
										build_id: 'build-1',
										deployment_digest: deploymentDigest,
									}
								},
							}),
						}
					: privateAppDb.prepare(),
		} as unknown as D1Database,
		REPO_SESSION_BLOBS: {
			get: async (key: string) => byKey.get(key)?.clone() ?? null,
		} as unknown as R2Bucket,
	}
}

export type FixtureOptions = {
	kodyId?: string
	app?: Record<string, unknown>
}

export function createFixture(options: FixtureOptions = {}) {
	const kodyId = options.kodyId ?? 'perf-app'
	const app = options.app ?? { entry: './src/app.ts' }
	const sourceId = `source-${kodyId}`
	const savedPackage = {
		id: `pkg-${kodyId}`,
		userId: ownerIdFromStored('user-1'),
		name: `@demo-user/${kodyId}`,
		kodyId,
		description: 'Minimal hello-world app',
		tags: [],
		searchText: null,
		sourceId,
		hasApp: true,
		hidden: true,
		isPrivate: true,
		isInternetVisible: false,
		createdAt: '2026-08-12T00:00:00.000Z',
		updatedAt: '2026-08-12T00:00:00.000Z',
	}
	const source = {
		id: sourceId,
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package' as const,
		entity_id: savedPackage.id,
		repo_id: `repo-${kodyId}`,
		published_commit: 'commit-1',
		indexed_commit: 'commit-1',
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-08-12T00:00:00.000Z',
		updated_at: '2026-08-12T00:00:00.000Z',
	}
	const manifestContent = JSON.stringify({
		name: `@demo-user/${kodyId}`,
		private: true,
		exports: { '.': './src/index.ts' },
		kody: {
			id: kodyId,
			description: 'Minimal hello-world app',
			app,
		},
	})
	return { savedPackage, source, manifestContent }
}
