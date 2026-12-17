import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceRowForUser: vi.fn(),
	loadPackageSourceBySourceId: vi.fn(),
}))
vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	readPublishedCredentialStamp: vi.fn(),
}))
vi.mock('./credential-stamp-store.ts', () => ({
	storePublishedCredentialStamp: vi.fn(),
	resolvePublishedCredentialDepStamps: vi.fn(async () => []),
}))

import {
	loadPackageSourceBySourceId,
	loadPackageSourceRowForUser,
} from '#worker/package-registry/source.ts'
import { readPublishedCredentialStamp } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { runIsolatedCredentialStampFleetPackage } from './credential-stamp-fleet.ts'
import { storePublishedCredentialStamp } from './credential-stamp-store.ts'

const loadRow = vi.mocked(loadPackageSourceRowForUser)
const loadSource = vi.mocked(loadPackageSourceBySourceId)
const readStamp = vi.mocked(readPublishedCredentialStamp)
const storeStamp = vi.mocked(storePublishedCredentialStamp)
const ownerUserId = ownerIdFromStored('org-1')

function sourceRow(id: string, publishedCommit: string | null) {
	return {
		id: `source-${id}`,
		user_id: ownerUserId,
		entity_kind: 'package' as const,
		entity_id: id,
		repo_id: `repo-${id}`,
		published_commit: publishedCommit,
		indexed_commit: publishedCommit,
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
	}
}

function loadedSource(
	id: string,
	files: Record<string, string>,
	publishedCommit = 'commit',
) {
	return {
		source: sourceRow(id, publishedCommit),
		manifest: {
			name: `@acme/${id}`,
			exports: { '.': './index.ts' },
			kody: { id, description: 'Demo.' },
		},
		files,
	}
}

test('credential stamp fleet apply restamps seal-ready packages missing a stamp', async () => {
	loadRow.mockResolvedValueOnce(sourceRow('missing', 'commit-missing') as never)
	loadSource.mockResolvedValueOnce(
		loadedSource(
			'missing',
			{
				'package.json': JSON.stringify({
					name: '@acme/missing',
					exports: { '.': './index.ts' },
					kody: { description: 'Missing stamp.' },
				}),
				'index.ts': 'export default async function run() { return 1 }',
			},
			'commit-missing',
		) as never,
	)
	readStamp.mockResolvedValueOnce(null)
	storeStamp.mockResolvedValueOnce({
		version: 1,
		keys: [],
		depStamps: [],
		stampHash: 'empty',
	})

	const result = await runIsolatedCredentialStampFleetPackage({} as Env, {
		packageId: 'missing',
		ownerUserId,
		packageName: '@acme/missing',
		kodyId: 'missing',
		sourceId: 'source-missing',
		publishedCommit: 'commit-missing',
		baseUrl: 'https://heykody.dev',
		dryRun: false,
	})

	expect(result.outcome.outcome).toBe('restamped')
	expect(storeStamp).toHaveBeenCalledOnce()
	expect(storeStamp).toHaveBeenCalledWith(
		expect.objectContaining({ manifestMode: 'published' }),
	)
})
