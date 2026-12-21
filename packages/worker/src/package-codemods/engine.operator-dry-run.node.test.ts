import { buildWriteCredentialMappingStatement } from '#worker/credentials/credential-mappings.ts'
import { expect, test } from 'vitest'
import {
	checkResult,
	cleanFiles,
	createEnv,
	getMocks,
	loadedSource,
	mockChecksByIndex,
	mockSinglePackage,
	savedPackage,
	setupMocks,
	step,
} from './engine.node.test-support.ts'

test('only an opted-in operator dry-run returns credential migration review details', async () => {
	setupMocks()
	const { env } = createEnv()
	const pkg = savedPackage('pkg-demo')
	mockSinglePackage(pkg)
	getMocks().loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: {
				...cleanFiles(),
				'index.ts':
					'export async function run() { return fetch("https://example.test", { headers: { "X-Key": "{{secret:DEMO}}" } }) }',
			},
			publishedCommit: 'commit-repo-demo',
			repoId: 'repo-demo',
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
	mockChecksByIndex(() => checkResult(true))
	await env.APP_DB.prepare(
		"INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket', ?, 'user', '')",
	)
		.bind(pkg.userId)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, allowed_hosts, kind, inject_json)
		VALUES ('key', 'bucket', 'DEMO', 'test-ciphertext', '["example.test"]', 'secret',
			'{"kind":"header","name":"X-Key","format":"{value}"}')`,
	).run()
	await buildWriteCredentialMappingStatement({
		db: env.APP_DB,
		orgId: pkg.userId,
		packageId: pkg.id,
		needKey: 'DEMO',
		target: { target: 'org' },
		credentialIds: ['key'],
		updatedByUserId: pkg.userId,
		now: new Date().toISOString(),
	}).run()
	const input = {
		codemodId: '0022-migrate-legacy-credentials',
		mode: 'dry-run' as const,
	}
	const operator = await step(env, {
		...input,
		includeOperatorOwnerDetail: true,
	})
	expect(operator.items[0]).toMatchObject({
		status: 'dry_run_ok',
		ownerDetail: {
			review: [
				{
					mappings: [{ key: 'DEMO', kind: 'secret' }],
					approval: {
						host: 'example.test',
						inject: { kind: 'header', name: 'X-Key', format: '{value}' },
					},
				},
			],
		},
	})
	const regular = await step(env, input)
	expect(regular.items[0]?.status).toBe('dry_run_ok')
	expect(regular.items[0]).not.toHaveProperty('ownerDetail')
})
