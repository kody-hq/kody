import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import { loadPublishedBundleArtifactByIdentity } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { PublishedPayloadLimitError } from '#worker/package-runtime/published-payload-kv.ts'
import { loadPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { adminLegacyPlaceholderFleetAuditCapability } from './admin-legacy-placeholder-fleet-audit.ts'

vi.mock('#worker/package-registry/repo.ts', { spy: true })
vi.mock('#worker/package-registry/source.ts', { spy: true })
vi.mock('#worker/package-runtime/published-bundle-artifacts.ts', { spy: true })
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', { spy: true })

test('fleet audit pages without hiding executable uses, bad parses, or missing bundles', async () => {
	const { appDb, db } = createTestOrgAuditWriter()
	const actorId = personIdFromStored('actor-1')
	await appDb
		.prepare(
			"INSERT INTO users (username, email, password_hash, stable_user_id) VALUES ('actor', 'actor@example.com', 'test', ?)",
		)
		.bind(actorId)
		.run()
	const ctx = {
		env: { APP_DB: appDb, AUDIT_DB: db } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: actorId,
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles: ['admin'],
			},
		}),
	}

	const packages = ['pkg-1', 'pkg-2'].map((id) => ({
		id,
		userId: actorId,
		sourceId: id,
	})) as unknown as Awaited<ReturnType<typeof listSavedPackagesPage>>
	vi.mocked(listSavedPackagesPage).mockImplementation(
		async (_db, { afterId, limit }) =>
			packages.filter((pkg) => pkg.id > (afterId ?? '')).slice(0, limit),
	)
	vi.mocked(loadPackageSourceRowForUser).mockImplementation(
		async ({ sourceId }) =>
			({
				id: sourceId,
				published_commit: 'a'.repeat(40),
				serving_commit: null,
				manifest_path: 'package.json',
				source_root: '',
			}) as Awaited<ReturnType<typeof loadPackageSourceRowForUser>>,
	)
	vi.mocked(loadPublishedSourceSnapshot).mockResolvedValue({
		files: {
			'package.json': JSON.stringify({
				name: '@test/test',
				exports: { '.': './index.js' },
				kody: { id: 'test', description: 'Test package' },
			}),
			'index.js':
				"// {{secret:commentFixture|scope=session}}\nexport default () => fetch('https://example.com/%7B%7Bsecret%3ApathFixture%7Cscope%3Dsession%7D%7D?key=%7B%7Bsecret%3AqueryFixture%7D%7D', { headers: { authorization: '{{secret:liveFixture|scope=package|ref=testRef}}' } })",
			'README.md': '{{secret:<name>}}',
		},
	} as unknown as NonNullable<
		Awaited<ReturnType<typeof loadPublishedSourceSnapshot>>
	>)
	vi.mocked(loadPublishedBundleArtifactByIdentity).mockImplementation(
		async ({ sourceId, kind }) => {
			if (sourceId === 'pkg-1') {
				return {
					artifact: {
						modules: {
							'dist/index.js':
								"// {{secret:bundleComment}}\nimport { token } from './lib/constants.test.js'; export default () => fetch('https://example.com', { headers: { authorization: token } });",
							'dist/lib/constants.test.js': {
								js: "export const token = '{{secret:bundleCredential|scope=user}}'",
							},
							'dist/example.txt': { text: '{{secret/provider:ref}}' },
							'dist/example.json': {
								json: { example: '{{secret/<provider>:<ref>}}' },
							},
						},
					},
				} as unknown as NonNullable<
					Awaited<ReturnType<typeof loadPublishedBundleArtifactByIdentity>>
				>
			}
			if (kind === 'module') return null
			return {
				artifact: { modules: { 'index.js': 'const =' } },
			} as unknown as NonNullable<
				Awaited<ReturnType<typeof loadPublishedBundleArtifactByIdentity>>
			>
		},
	)

	const audit = (cursor?: string) =>
		adminLegacyPlaceholderFleetAuditCapability.handler(
			{ cursor, limit: 1 },
			ctx,
		)
	const first = await audit()
	expect(first).toMatchObject({
		packages: [
			{
				packageId: 'pkg-1',
				revisions: [
					{
						commitSha: 'a'.repeat(40),
						source: {
							executable: 3,
							inert: 2,
							keyScopes: {
								executable: { session: 1, package: 1, user: 0, none: 1 },
								inert: { session: 1, package: 0, user: 0, none: 0 },
							},
						},
						artifacts: {
							executable: 4,
							inert: 6,
							keyScopes: { executable: { user: 4 } },
						},
					},
				],
			},
		],
		nextCursor: 'pkg-1',
		complete: true,
		clean: false,
	})
	expect(JSON.stringify(first)).not.toMatch(
		/liveFixture|pathFixture|queryFixture|commentFixture|bundleComment|bundleCredential|testRef|example\.com/,
	)
	const second = await audit(first.nextCursor!)
	expect(second).toMatchObject({
		packages: [
			{
				packageId: 'pkg-2',
				revisions: [
					{
						artifacts: { unparsedModules: 1, unscannedArtifacts: 1 },
					},
				],
			},
		],
		nextCursor: null,
		complete: false,
		clean: false,
	})

	const artifactByteLimits: Array<number | undefined> = []
	vi.mocked(loadPublishedBundleArtifactByIdentity).mockImplementationOnce(
		async ({ payloadBudget }) => {
			artifactByteLimits.push(payloadBudget?.().maxBytes)
			throw new PublishedPayloadLimitError('Oversized test artifact.')
		},
	)
	const oversized = await audit()
	expect(artifactByteLimits).toEqual([512 * 1024])
	expect(oversized).toMatchObject({
		packages: [{ revisions: [{ artifacts: { unscannedArtifacts: 1 } }] }],
		nextCursor: 'pkg-1',
		complete: false,
		clean: false,
	})

	const files = {
		'package.json': JSON.stringify({
			name: '@test/test',
			exports: Object.fromEntries(
				Array.from({ length: 30 }, (_, i) => [`./entry-${i}`, './index.js']),
			),
			kody: { id: 'test', description: 'Test package' },
		}),
		'index.js': 'export default () => null',
	}
	vi.mocked(loadPublishedSourceSnapshot).mockResolvedValueOnce({
		files,
	} as unknown as NonNullable<
		Awaited<ReturnType<typeof loadPublishedSourceSnapshot>>
	>)
	const artifactLoad = vi.mocked(loadPublishedBundleArtifactByIdentity)
	const callsBefore = artifactLoad.mock.calls.length
	const exhausted = await audit()
	expect(artifactLoad.mock.calls.length - callsBefore).toBe(39)
	expect(exhausted).toMatchObject({
		packages: [{ revisions: [{ artifacts: { unscannedArtifacts: 21 } }] }],
		nextCursor: 'pkg-1',
		complete: false,
		clean: false,
	})
	expect(await audit(exhausted.nextCursor!)).toMatchObject({
		packages: [{ packageId: 'pkg-2' }],
		nextCursor: null,
	})
})
