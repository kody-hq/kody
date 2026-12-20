import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import { loadPublishedBundleArtifactByIdentity } from '#worker/package-runtime/published-bundle-artifacts.ts'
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
				"// {{secret:commentFixture}}\nexport default () => fetch('https://example.com/%7B%7Bsecret%3ApathFixture%7D%7D?key=%7B%7Bsecret%3AqueryFixture%7D%7D', { headers: { authorization: '{{secret:liveFixture}}' } })",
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
								js: "export const token = '{{secret:bundleCredential}}'",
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
						source: { executable: 3, inert: 2 },
						artifacts: { executable: 3, inert: 6 },
					},
				],
			},
		],
		nextCursor: 'pkg-1',
		complete: true,
		clean: false,
	})
	expect(JSON.stringify(first)).not.toMatch(
		/liveFixture|pathFixture|queryFixture|commentFixture|bundleComment|bundleCredential|example\.com/,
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
})
