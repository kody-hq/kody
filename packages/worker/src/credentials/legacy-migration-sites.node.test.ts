import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { checkLegacyPlaceholderPublish } from './legacy-placeholder-publish-gate.ts'
import { expect, test, vi } from 'vitest'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	findRemovedLegacyMigrationSites,
	readLegacyMigrationEvidence,
	scanLegacyMigrationSites,
} from './legacy-migration-sites.ts'

const { loadPublishedSourceSnapshot } = vi.hoisted(() => ({
	loadPublishedSourceSnapshot: vi.fn(),
}))
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	loadPublishedSourceSnapshot,
}))

test('finds removed executable secret and integration-token sites, not inert examples', async () => {
	const before = await scanLegacyMigrationSites({
		'index.ts': `
			export const run = () => fetch('https://api.example.com', {
				headers: {
					authorization: 'Bearer {{integration-token:account}}',
					'x-api-key': '{{secret:key}}',
				},
			})
			// Example only: {{secret:example}}
		`,
	})
	const after = await scanLegacyMigrationSites({})
	const removed = findRemovedLegacyMigrationSites(before, after)
	expect(removed.complete).toBe(true)
	expect(removed.placeholders.map(({ site }) => JSON.parse(site)[1])).toEqual([
		'{{integration-token:account}}',
		'{{secret:key}}',
	])
})

test('retains distinctions between literal and unproven OAuth helper references', async () => {
	const before = await scanLegacyMigrationSites({
		'index.ts': `
			import { createAuthenticatedFetch } from 'kody:runtime'
			export const getDefault = () => createAuthenticatedFetch('account')
			export const getAccount = (name) => createAuthenticatedFetch(name)
		`,
	})
	const after = await scanLegacyMigrationSites({
		'index.ts': `
			import { createAuthenticatedFetch } from 'kody:runtime'
			export const getDefault = () => createAuthenticatedFetch('account')
		`,
	})
	expect([...before.oauthHelperSites]).toEqual([
		[JSON.stringify(['index.ts', 'account']), 1],
		[JSON.stringify(['index.ts', null]), 1],
	])
	expect(findRemovedLegacyMigrationSites(before, after)).toEqual({
		complete: true,
		placeholders: [],
		oauthHelpers: [{ site: JSON.stringify(['index.ts', null]), count: 1 }],
	})
})

test('marks comparison incomplete when either revision has unreadable modules', async () => {
	const before = await scanLegacyMigrationSites({
		'index.ts': 'export const broken = )',
	})
	const after = await scanLegacyMigrationSites({})
	expect(findRemovedLegacyMigrationSites(before, after).complete).toBe(false)
	expect(findRemovedLegacyMigrationSites(after, before).complete).toBe(false)
})

test('tracks literal and computed OAuth aliases but not shadowed aliases', async () => {
	const scan = await scanLegacyMigrationSites({
		'index.ts': `
			import { createAuthenticatedFetch as open } from 'kody:runtime'
			export const selected = (name) => open(name)
			export const fixed = () => open('mail')
			export const shadowed = (open) => open('other')
		`,
	})
	expect([...scan.oauthHelperSites]).toEqual([
		[JSON.stringify(['index.ts', null]), 1],
		[JSON.stringify(['index.ts', 'mail']), 1],
	])
})

const source: EntitySourceRow = {
	id: 'source',
	user_id: ownerIdFromStored('org'),
	entity_kind: 'package',
	entity_id: 'package',
	repo_id: 'repo',
	published_commit: 'held',
	serving_commit: 'serving',
	held_commit: 'held',
	indexed_commit: null,
	manifest_path: 'package.json',
	source_root: '/',
	last_external_check_at: null,
	external_check_until: null,
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z',
}
const env = {} as Env

test('warns without blocking a clean credential publish when the serving snapshot is unavailable', async () => {
	loadPublishedSourceSnapshot.mockResolvedValueOnce(null)
	await expect(
		checkLegacyPlaceholderPublish({
			env,
			source,
			nextCommit: 'next',
			files: {
				'package.json': JSON.stringify({
					name: '@example/package',
					kody: {
						description: 'Migration fixture',
						credentials: { mail: { kind: 'secret', description: 'Mail' } },
					},
				}),
				'index.ts': "export const run = () => credential('mail')",
			},
		}),
	).resolves.toMatchObject({
		block: false,
		message: expect.stringContaining(
			'Existing credential resolution is unchanged',
		),
	})
})

function manifest(enabled: boolean) {
	return JSON.stringify({
		name: '@example/package',
		kody: {
			id: 'package',
			description: 'Migration fixture',
			jobs: {
				sync: {
					entry: './index.ts',
					schedule: { type: 'cron', expression: '0 1 * * *' },
					enabled,
				},
			},
		},
	})
}

test('compares against the serving revision and detects a trigger change', async () => {
	loadPublishedSourceSnapshot.mockResolvedValueOnce({
		manifestPath: 'previous/package.json',
		sourceRoot: 'previous',
		files: {
			'previous/package.json': manifest(false),
			'previous/index.ts':
				"export const run = () => fetch('https://example.com', { headers: { 'x-key': '{{secret:key}}' } })",
		},
	})
	const result = await readLegacyMigrationEvidence({
		env,
		source,
		nextCommit: 'next',
		files: { 'package.json': manifest(true) },
	})
	expect(loadPublishedSourceSnapshot).toHaveBeenLastCalledWith({
		env,
		source: { ...source, published_commit: 'serving' },
		userId: source.user_id,
	})
	expect(result).toMatchObject({
		status: 'compared',
		servingCommit: 'serving',
		triggerChanged: true,
		complete: true,
		placeholders: [{ count: 1 }],
	})
})

test('refuses recovered baselines, first publishes, and same-commit retries as evidence', async () => {
	const input = { env, source, nextCommit: 'next', files: {} }
	loadPublishedSourceSnapshot.mockResolvedValueOnce({
		recoveredFromArtifacts: true,
		files: {},
	})
	expect(await readLegacyMigrationEvidence(input)).toEqual({
		status: 'unverifiable_baseline',
		servingCommit: 'serving',
	})
	expect(
		await readLegacyMigrationEvidence({
			...input,
			source: { ...source, published_commit: null, serving_commit: null },
		}),
	).toEqual({ status: 'no_baseline' })
	expect(
		await readLegacyMigrationEvidence({ ...input, nextCommit: 'serving' }),
	).toEqual({ status: 'not_applicable' })
})

test('scopes removed legacy use to new credential calls, not untouched needs', async () => {
	const manifestContent = JSON.stringify({
		name: '@example/package',
		kody: {
			description: 'Migration fixture',
			credentials: {
				migrated: { kind: 'secret', description: 'Migrated token' },
				untouched: { kind: 'secret', description: 'Independent token' },
			},
		},
	})
	const legacy = `export const run = () => fetch('https://example.com', {
		headers: { 'x-key': '{{secret:old-name}}' },
	})`
	const migrated = `import { credential } from 'kody:runtime'
		export const run = () => credential('migrated')`
	const compare = (module: string) => {
		loadPublishedSourceSnapshot.mockResolvedValueOnce({
			manifestPath: 'package.json',
			sourceRoot: '/',
			files: { 'package.json': manifestContent, 'index.ts': legacy },
		})
		return readLegacyMigrationEvidence({
			env,
			source,
			nextCommit: 'next',
			files: { 'package.json': manifestContent, 'index.ts': module },
		})
	}
	await expect(compare(migrated)).resolves.toMatchObject({
		status: 'compared',
		needKeys: ['migrated'],
	})
	await expect(
		compare(`${legacy}\n${migrated.replace('const run', 'const another')}`),
	).resolves.toMatchObject({ status: 'compared', needKeys: [] })
})

test('publish warns only for the string grant', async () => {
	const check = (options: string) =>
		checkLegacyPlaceholderPublish({
			env,
			source,
			files: {
				'package.json': JSON.stringify({
					name: '@example/package',
					kody: { description: 'test' },
				}),
				'index.ts': `import {oauthClientCredentials} from 'kody:runtime'
 export const run=()=>oauthClientCredentials(${options})`,
			},
		})
	await expect(check('{}')).resolves.toMatchObject({
		block: false,
		message: expect.stringContaining('client.fetch()'),
	})
	await expect(check("{tokenFormat:'client'}")).resolves.toBeNull()
})
