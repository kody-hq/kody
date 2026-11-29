import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { DatabaseSync } from 'node:sqlite'
import * as Effect from 'effect/Effect'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { accessGrantCapability } from '#mcp/capabilities/access/access-grants.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { buildPublishedSourceManifestSnapshotKvKey } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { resolveGitHttpTargetAccess } from '#worker/repo/git-http-target.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { insertCommunityFork } from './repo.ts'
import { CommunityActionError } from './errors.ts'
import {
	findExistingPrivatePackageFork,
	forkPrivatePackage,
	loadReadablePrivateForkSource,
	preparePrivatePackageFork,
	privatePackageForkNotFoundMessage,
} from './service.ts'

const artifactMocks = vi.hoisted(() => ({
	resolveArtifactSourceHead: vi.fn(),
	readArtifactTreeAtCommit: vi.fn(),
}))

vi.mock('#worker/repo/artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/repo/artifacts.ts')>()),
	resolveArtifactSourceHead: (...args: Array<unknown>) =>
		Effect.tryPromise({
			try: () => artifactMocks.resolveArtifactSourceHead(...args),
			catch: (error) => error,
		}),
}))

vi.mock('#worker/repo/artifact-file.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/repo/artifact-file.ts')>()),
	readArtifactTreeAtCommit: (...args: Array<unknown>) =>
		Effect.tryPromise({
			try: () => artifactMocks.readArtifactTreeAtCommit(...args),
			catch: (error) => error,
		}),
}))

const migrationsDirectory = new URL('../../migrations/', import.meta.url)

async function seed() {
	silenceIncidentalRuntimeWarnings()
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	await runEdge(ensureOrgsTestSchema(db))
	const env = { APP_DB: db, AUDIT_DB: createAuditTestDb() } as Env
	const people = {
		owner: testStableUserIdFromEmail('pf-owner@example.com'),
		reader: testStableUserIdFromEmail('pf-reader@example.com'),
		stranger: testStableUserIdFromEmail('pf-stranger@example.com'),
	}
	for (const [name, id] of Object.entries(people)) {
		await runEdge(
			provisionPersonalOrg(db, {
				stableUserId: id,
				username: `pf-${name}`,
			}),
		)
	}
	const packageId = crypto.randomUUID()
	await runEdge(
		insertSavedPackage(db, {
			id: packageId,
			user_id: ownerIdFromStored(people.owner),
			name: '@pf-owner/notes',
			kody_id: 'notes',
			description: 'notes',
			tags_json: '[]',
			search_text: null,
			source_id: `source-${packageId}`,
			has_app: 1,
			has_skills: 0,
			hidden: 0,
			is_private: 1,
		}),
	)
	await db
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id,
			 published_commit, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
		)
		.bind(
			`source-${packageId}`,
			ownerIdFromStored(people.owner),
			packageId,
			`repo-${packageId}`,
			'2026-01-01T00:00:00.000Z',
			'2026-01-01T00:00:00.000Z',
		)
		.run()
	await runEdge(
		accessGrantCapability.handler(
			{
				resource_type: 'package',
				resource_id: packageId,
				subject_type: 'user',
				subject_id: people.reader,
				preset: 'read',
			},
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://heykody.dev',
					user: {
						userId: personIdFromStored(people.owner),
						email: 'pf-owner@example.com',
						displayName: 'pf-owner',
						username: 'pf-owner',
					},
				}),
			},
		),
	)
	const viewer = (name: keyof typeof people) => ({
		userId: personIdFromStored(people[name]),
		username: `pf-${name}`,
	})
	const sourcePackage = { ownerId: ownerIdFromStored(people.owner), packageId }
	return { db, env, people, packageId, sourcePackage, viewer }
}

test('a Read grantee and the owner may read the private source; a stranger may not', async () => {
	const { env, sourcePackage, viewer } = await seed()
	expect(
		(
			await runEdge(
				loadReadablePrivateForkSource({
					env,
					reader: viewer('reader'),
					sourcePackage,
				}),
			)
		)?.id,
	).toBe(sourcePackage.packageId)
	expect(
		(
			await runEdge(
				loadReadablePrivateForkSource({
					env,
					reader: viewer('owner'),
					sourcePackage,
				}),
			)
		)?.id,
	).toBe(sourcePackage.packageId)
	expect(
		await runEdge(
			loadReadablePrivateForkSource({
				env,
				reader: viewer('stranger'),
				sourcePackage,
			}),
		),
	).toBeNull()
})

test('a stranger cannot fork and learns nothing, even when forks exist', async () => {
	const { db, env, people, packageId, sourcePackage, viewer } = await seed()
	await runEdge(
		insertCommunityFork(db, {
			id: 'fork-private-1',
			listing_id: null,
			upstream_owner_id: ownerIdFromStored(people.owner),
			upstream_package_id: packageId,
			forker_user_id: ownerIdFromStored(people.stranger),
			origin_commit: 'commit-1',
			forked_package_id: 'forked-package-1',
			forked_source_id: 'forked-source-1',
			target_kody_id: 'notes',
			listing_name: '@pf-owner/notes',
			listing_kody_id: 'notes',
			claim_key: `package:${packageId}`,
		}),
	)
	await expect(
		runEdge(
			forkPrivatePackage({
				env,
				baseUrl: 'https://heykody.dev',
				userId: ownerIdFromStored(people.stranger),
				expectedPackageScope: 'pf-stranger',
				sourcePackage,
				reader: viewer('stranger'),
				actor: 'human',
			}),
		),
	).rejects.toThrow(privatePackageForkNotFoundMessage)
	await expect(
		runEdge(
			forkPrivatePackage({
				env,
				baseUrl: 'https://heykody.dev',
				userId: ownerIdFromStored(people.stranger),
				expectedPackageScope: 'pf-stranger',
				sourcePackage: { ...sourcePackage, packageId: crypto.randomUUID() },
				reader: viewer('stranger'),
				actor: 'human',
			}),
		),
	).rejects.toThrow(privatePackageForkNotFoundMessage)
})

test('a private fork record tracks its upstream package and is found again', async () => {
	const { db, env, people, packageId, sourcePackage } = await seed()
	await runEdge(
		insertCommunityFork(db, {
			id: 'fork-private-2',
			listing_id: null,
			upstream_owner_id: ownerIdFromStored(people.owner),
			upstream_package_id: packageId,
			forker_user_id: ownerIdFromStored(people.reader),
			origin_commit: 'commit-1',
			forked_package_id: 'forked-package-2',
			forked_source_id: 'forked-source-2',
			target_kody_id: 'notes',
			listing_name: '@pf-owner/notes',
			listing_kody_id: 'notes',
			claim_key: `package:${packageId}`,
		}),
	)
	const existing = await runEdge(
		findExistingPrivatePackageFork({
			env,
			userId: ownerIdFromStored(people.reader),
			sourcePackage,
		}),
	)
	expect(existing).toMatchObject({
		id: 'fork-private-2',
		listingId: null,
		upstreamOwnerId: ownerIdFromStored(people.owner),
		upstreamPackageId: packageId,
		forkerUserId: ownerIdFromStored(people.reader),
	})
	await expect(
		db
			.prepare(
				`INSERT INTO community_forks (id, listing_id, forker_user_id, origin_commit,
				 forked_package_id, forked_source_id, target_kody_id, listing_name,
				 listing_kody_id, created_at)
				 VALUES ('bad', NULL, 'x', 'c', 'p', 's', 'k', 'n', 'k', '2026-01-01')`,
			)
			.run(),
	).rejects.toThrow()
})

test('a Read grantee can clone the private package; a stranger cannot see it', async () => {
	const { env, viewer } = await seed()
	const clone = (name: 'reader' | 'stranger') =>
		resolveGitHttpTargetAccess({
			env,
			viewer: viewer(name),
			ownerHandle: 'pf-owner',
			repoName: 'notes',
			scopes: null,
			needWrite: false,
		})
	expect(await runEdge(clone('reader'))).not.toBeNull()
	expect(await runEdge(clone('stranger'))).toBeNull()
})

function noteFiles(readme: string) {
	return {
		'package.json': JSON.stringify({
			name: '@pf-owner/notes',
			version: '1.0.0',
			kody: { id: 'notes', description: 'notes' },
		}),
		'README.md': readme,
	}
}

function prepareReaderFork(
	seeded: Awaited<ReturnType<typeof seed>>,
	expectedOriginCommit?: string,
) {
	return runEdge(
		preparePrivatePackageFork({
			env: seeded.env,
			baseUrl: 'https://heykody.dev',
			userId: ownerIdFromStored(seeded.people.reader),
			expectedPackageScope: 'pf-reader',
			sourcePackage: seeded.sourcePackage,
			reader: seeded.viewer('reader'),
			expectedOriginCommit,
		}),
	)
}

test('a private fork reads HEAD from origin git when no snapshot API or KV snapshot exists (production shape)', async () => {
	const seeded = await seed()
	expect(seeded.env.CLOUDFLARE_API_SOURCE_SNAPSHOTS).toBeUndefined()
	artifactMocks.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'commit-2',
		branch: 'main',
	})
	artifactMocks.readArtifactTreeAtCommit.mockImplementation(
		async (input: { commit: string }) =>
			input.commit === 'commit-2' ? noteFiles('# head') : null,
	)

	const prepared = await prepareReaderFork(seeded, 'commit-2')

	expect(prepared.originCommit).toBe('commit-2')
	expect(prepared.files['README.md']).toBe('# head')
	expect(prepared.upstreamPackageId).toBe(seeded.packageId)
	expect(artifactMocks.readArtifactTreeAtCommit).toHaveBeenCalledWith({
		env: seeded.env,
		repoId: `repo-${seeded.packageId}`,
		commit: 'commit-2',
	})
})

test('a private fork checks the expected commit against the tree it resolved, not the preferred HEAD', async () => {
	const seeded = await seed()
	const sourceId = `source-${seeded.packageId}`
	const publishedCommit = 'commit-1'
	const files = noteFiles('# published')
	const manifestKey = buildPublishedSourceManifestSnapshotKvKey({
		sourceId,
		publishedCommit,
	})
	seeded.env.BUNDLE_ARTIFACTS_KV = {
		get: async (key: string) => {
			if (key === manifestKey) {
				return {
					version: 1,
					sourceId,
					publishedCommit,
					manifestPath: 'package.json',
					manifestContent: files['package.json'],
					createdAt: '2026-01-01T00:00:00.000Z',
				}
			}
			if (key === `source-snapshot:v1:${sourceId}:${publishedCommit}`) {
				return { version: 1, sourceId, publishedCommit, files }
			}
			return null
		},
	} as unknown as KVNamespace
	artifactMocks.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'commit-2',
		branch: 'main',
	})
	artifactMocks.readArtifactTreeAtCommit.mockResolvedValue(null)

	await expect(prepareReaderFork(seeded, 'commit-2')).rejects.toThrow(
		'This package changed after you opened it.',
	)

	const prepared = await prepareReaderFork(seeded)
	expect(prepared.originCommit).toBe('commit-1')
	expect(prepared.files['README.md']).toBe('# published')
})

test('a private fork rewrites self-imports using the recovered manifest name', async () => {
	const seeded = await seed()
	artifactMocks.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'commit-2',
		branch: 'main',
	})
	artifactMocks.readArtifactTreeAtCommit.mockResolvedValue({
		...noteFiles('# renamed'),
		'package.json': JSON.stringify({
			name: '@pf-owner/notes-next',
			version: '1.0.0',
			kody: { id: 'notes', description: 'notes' },
		}),
		'src/index.ts': "export { helper } from '@pf-owner/notes-next/helper'\n",
	})

	const prepared = await prepareReaderFork(seeded, 'commit-2')

	expect(prepared.files['src/index.ts']).toBe(
		"export { helper } from '@pf-reader/notes/helper'\n",
	)
})

test('a fork of a package that declares kody.emits renames its topics and their references to the fork scope', async () => {
	const seeded = await seed()
	artifactMocks.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'commit-2',
		branch: 'main',
	})
	artifactMocks.readArtifactTreeAtCommit.mockResolvedValue({
		...noteFiles('Emits `@pf-owner/notes.*` events.'),
		'package.json': JSON.stringify({
			name: '@pf-owner/notes',
			version: '1.0.0',
			exports: { '.': './src/index.ts' },
			kody: {
				id: 'notes',
				description: 'notes',
				emits: {
					'@pf-owner/notes.note.created': { description: 'Note created' },
				},
				subscriptions: {
					'@pf-owner/notes.note.created': { handler: './src/on-note.ts' },
				},
			},
		}),
		'src/index.ts':
			"export const noteCreated = '@pf-owner/notes.note.created'\n",
	})

	const prepared = await prepareReaderFork(seeded, 'commit-2')

	const manifest = JSON.parse(prepared.files['package.json']!) as {
		name: string
		kody: { emits: object; subscriptions: object }
	}
	expect(manifest.name).toBe('@pf-reader/notes')
	expect(Object.keys(manifest.kody.emits)).toEqual([
		'@pf-reader/notes.note.created',
	])
	expect(Object.keys(manifest.kody.subscriptions)).toEqual([
		'@pf-reader/notes.note.created',
	])
	expect(prepared.files['src/index.ts']).toBe(
		"export const noteCreated = '@pf-reader/notes.note.created'\n",
	)
	expect(prepared.files['README.md']).toBe('Emits `@pf-reader/notes.*` events.')
	expect(JSON.stringify(prepared.files)).not.toContain('@pf-owner/')
})

test('a private fork without package.json at HEAD is a caller error', async () => {
	const seeded = await seed()
	artifactMocks.resolveArtifactSourceHead.mockResolvedValue({
		commit: 'commit-2',
		branch: 'main',
	})
	artifactMocks.readArtifactTreeAtCommit.mockResolvedValue({
		'README.md': '# readme only',
	})

	await expect(prepareReaderFork(seeded, 'commit-2')).rejects.toSatisfy(
		(error: unknown) =>
			error instanceof CommunityActionError &&
			error.message ===
				'This package has no package.json on its default branch.',
	)
})
