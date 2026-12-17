import { env } from 'cloudflare:workers'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { readPublishedCredentialStamp } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { createIsolatedPublishWorkRunner } from './publish-work.ts'
import type { EntitySourceRow } from './types.ts'

test('a RepoSession reads the nested manifest through KV and refuses an expired asset batch', async () => {
	const userId = ownerIdFromStored(crypto.randomUUID())
	const source = {
		id: crypto.randomUUID(),
		user_id: userId,
		manifest_path: 'apps/demo/package.json',
		source_root: 'apps/demo',
		entity_kind: 'package',
	} as EntitySourceRow
	const runner = createIsolatedPublishWorkRunner(env)!
	const stagingKey = await runner.stage({
		userId,
		tree: {
			files: {
				'apps/demo/assets/image.png': '\0'.repeat(800_000),
				[source.manifest_path]: JSON.stringify({
					name: '@user/demo',
					kody: {
						id: 'demo',
						description: 'Demo',
						credentials: {
							ALERTS: { kind: 'secret', description: 'Demo alerts' },
						},
					},
				}),
			},
			kodyIgnoredDeclarationFiles: [],
		},
	})
	const stamp = (publishedCommit: string) =>
		runner.run({
			op: 'store-credential-stamp',
			stagingKey,
			userId,
			input: { source, publishedCommit },
		})
	const stored = (publishedCommit: string) =>
		readPublishedCredentialStamp({ env, sourceId: source.id, publishedCommit })
	try {
		await expect(stamp('first')).resolves.toEqual({ stamped: true })
		await expect(stored('first')).resolves.toMatchObject({ keys: ['ALERTS'] })
		await env.BUNDLE_ARTIFACTS_KV.delete(`${stagingKey}:chunk:0`)
		await expect(stamp('second')).rejects.toThrow('staging data expired')
		await expect(stored('second')).resolves.toBeNull()
	} finally {
		await runner.discard(stagingKey)
	}
})
