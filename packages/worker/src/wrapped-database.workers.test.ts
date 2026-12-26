import {
	applyD1Migrations,
	createExecutionContext,
	type D1Migration,
	waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { packageEventsDispatchQueueName } from '#worker/package-events/dispatch-queue-names.ts'
import type { PackageEventsDispatchQueueMessage } from '#worker/package-events/dispatch-queue-producer.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	deriveRequestContext,
	requestLineage,
} from '#worker/request-context/request-context.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	enableSubscriptionForOwner,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import worker from './index.ts'

const topic = '@fixture/rooms.message.posted'
const sandboxTimeoutMs = 60_000

/** One bindings object, as every queue batch of an isolate sees it. */
async function setup(username: string) {
	silenceIncidentalRuntimeWarnings()
	const migrations = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, migrations.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, migrations.TEST_AUDIT_MIGRATIONS)
	const email = `${username}@example.com`
	const userId = testStableUserIdFromEmail(email)
	await seedAccount({ db: env.APP_DB, email, username })
	const counting = createCountingD1(env.APP_DB)
	const bindings = { ...env, APP_DB: counting.db } as Env
	/** Plan and flag reads since the last call. */
	function takeReads() {
		const { statements } = counting
		const reads = {
			plan: statements.filter((sql) =>
				sql.startsWith('SELECT o.id AS org_id, o.plan,'),
			).length,
			flags: statements.filter((sql) =>
				/^SELECT key, enabled, .+ FROM feature_flags$/.test(sql),
			).length,
		}
		counting.reset()
		return reads
	}
	return { bindings, takeReads, userId, username }
}

async function seedSubscriber(input: { userId: string; username: string }) {
	const { userId, username } = input
	const db = env.APP_DB
	const sourceId = `source-${username}`
	const packageId = `package-${username}`
	const name = `@${username}/listener`
	const entryPoint = 'src/on-message.ts'
	const artifactName = `subscription:${topic}`
	const artifactKey = `bundle-artifact:v1:${sourceId}:commit-1:module:${artifactName}:${entryPoint}`
	const now = new Date().toISOString()
	await db.batch([
		db
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at, updated_at)
				 VALUES (?, ?, ?, 'listener', 'Listener', ?, ?, ?)`,
			)
			.bind(packageId, userId, name, sourceId, now, now),
		db
			.prepare(
				`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, manifest_path, source_root, created_at, updated_at)
				 VALUES (?, ?, 'package', ?, ?, 'commit-1', 'package.json', '/', ?, ?)`,
			)
			.bind(sourceId, userId, packageId, `repo-${username}`, now, now),
		db
			.prepare(
				`INSERT INTO published_bundle_artifacts (id, user_id, source_id, published_commit, artifact_kind, artifact_name, entry_point, kv_key, dependencies_json, created_at, updated_at)
				 VALUES (?, ?, ?, 'commit-1', 'module', ?, ?, ?, '[]', ?, ?)`,
			)
			.bind(
				`artifact-${username}`,
				userId,
				sourceId,
				artifactName,
				entryPoint,
				artifactKey,
				now,
				now,
			),
	])
	await enableSubscriptionForOwner({ db, userId, packageId, topic })
	const snapshot = { sourceId, publishedCommit: 'commit-1' }
	const kv = env.BUNDLE_ARTIFACTS_KV
	await kv.put(buildPublishedCredentialNeedsKvKey(snapshot), '[]')
	await kv.put(
		buildPublishedSourceManifestSnapshotKvKey(snapshot),
		JSON.stringify({
			version: 1,
			...snapshot,
			manifestPath: 'package.json',
			manifestContent: JSON.stringify({
				name,
				exports: { '.': './src/index.ts' },
				kody: {
					id: 'listener',
					description: 'Listener',
					subscriptions: { [topic]: { handler: `./${entryPoint}` } },
				},
			}),
			createdAt: now,
		}),
	)
	await kv.put(
		artifactKey,
		JSON.stringify({
			version: 1,
			kind: 'module',
			artifactName,
			...snapshot,
			entryPoint,
			mainModule: 'dist/subscription.js',
			modules: {
				'dist/subscription.js': 'export default async () => "handled"',
			},
			dependencies: [],
			packageContext: { packageId, kodyId: 'listener', sourceId },
			createdAt: now,
		}),
	)
	return { packageId, kodyId: 'listener' }
}

test(
	'the second queue batch reuses the plan and flag reads of the first',
	{ timeout: sandboxTimeoutMs },
	async () => {
		const account = await setup('fixture-queue')
		const { bindings, takeReads, userId, username } = account
		const source = await seedSubscriber(account)
		const lineage = requestLineage(
			deriveRequestContext({
				user: {
					userId: personIdFromStored(userId),
					personalOrgId: ownerIdFromStored(userId),
					username,
				},
				source: { kind: 'mcp-oauth' },
			}),
		)
		async function deliver(idempotencyKey: string) {
			const ctx = createExecutionContext()
			const outcomes: Array<string> = []
			const body: PackageEventsDispatchQueueMessage = {
				userId: ownerIdFromStored(userId),
				topic,
				idempotencyKey,
				payload: {},
				source,
				invokeDepth: 0,
				lineage,
			}
			const batch = {
				queue: packageEventsDispatchQueueName,
				messages: [
					{
						id: idempotencyKey,
						timestamp: new Date(),
						attempts: 1,
						body,
						ack: () => outcomes.push('ack'),
						retry: () => outcomes.push('retry'),
					},
				],
				ackAll() {},
				retryAll() {},
			} as unknown as MessageBatch<unknown>
			await worker.queue!(batch as never, bindings, ctx)
			await waitOnExecutionContext(ctx)
			expect(outcomes).toEqual(['ack'])
			return takeReads()
		}

		expect(await deliver('message-1')).toEqual({ plan: 1, flags: 1 })
		expect(await deliver('message-2')).toEqual({ plan: 0, flags: 0 })
	},
)
