import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	accessFixture,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'
import {
	readPublishedCredentialNeeds,
	writePublishedCredentialNeeds,
} from './published-runtime-artifacts.ts'

test('a repair replaces the D1 revision and activation does not trust an earlier epoch', async () => {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
	await seedPackageAppAccessFixture()
	const { orgId, publicApp } = accessFixture
	const input = {
		env,
		userId: orgId,
		sourceId: `src-${publicApp.id}`,
		publishedCommit: publicApp.approvedCommit,
	}
	const old = [{ key: 'calendar', supplier: 'publisher' }]
	const repaired = [{ key: 'calendar', supplier: 'executor', required: true }]
	const read = () =>
		env.APP_DB.prepare(
			`SELECT epoch, revision, payload_json, complete
			FROM package_app_credential_needs
			WHERE org_id = ? AND package_id = ? AND source_id = ? AND published_commit = ?`,
		)
			.bind(orgId, publicApp.id, input.sourceId, input.publishedCommit)
			.first<{ epoch: number; revision: string }>()
	const trusted = async () =>
		await env.APP_DB.prepare(
			`SELECT n.revision FROM package_app_credential_needs n
			JOIN package_app_credential_needs_rollout r
				ON r.id = 1 AND r.enabled = 1 AND r.epoch = n.epoch WHERE n.complete = 1`,
		).first<string>('revision')
	const activate = () =>
		env.APP_DB.prepare(
			`UPDATE package_app_credential_needs_rollout SET enabled = 1, epoch = epoch + 1
			WHERE id = 1 AND enabled = 0 RETURNING epoch`,
		).first<number>('epoch')

	await writePublishedCredentialNeeds({ ...input, needs: old })
	const first = await read()
	expect(first).toMatchObject({
		epoch: 0,
		payload_json: JSON.stringify(old),
		complete: 1,
	})
	expect(await trusted()).toBeNull()
	expect(await activate()).toBe(1)
	expect(await activate()).toBeNull()
	expect(await trusted()).toBeNull()

	await writePublishedCredentialNeeds({ ...input, needs: repaired })
	const second = await read()
	expect(second).toMatchObject({
		epoch: 1,
		payload_json: JSON.stringify(repaired),
		complete: 1,
	})
	expect(second?.revision).not.toBe(first?.revision)
	expect(await trusted()).toBe(second?.revision)
	expect(await readPublishedCredentialNeeds(input)).toEqual(repaired)
	await env.APP_DB.prepare(
		'UPDATE package_app_credential_needs_rollout SET enabled = 0 WHERE id = 1',
	).run()
	expect(await trusted()).toBeNull()
	expect(await activate()).toBe(2)
	expect(await trusted()).toBeNull()
})
