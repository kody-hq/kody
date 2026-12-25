import { env } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import { checkRateLimit } from '#app/rate-limit.ts'
import type { PackageInvocationRequest } from '#worker/package-invocations/common.ts'
import {
	createRequestHash,
	resolveExistingInvocation,
	type ResolvableInvocationRecord,
} from '#worker/package-invocations/idempotency.ts'
import type * as PackageInvocationServiceModule from '#worker/package-invocations/service.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	parseAuthoredPackageJson,
	type PackageWebhookManifestEntry,
} from '#worker/package-registry/manifest.ts'
import { clearRunRecords, listRunRecords } from '#worker/run-records/service.ts'
import { entitySourcesTableSql } from '#worker/repo/entity-sources-test-schema.ts'
import {
	buildWebhookTimestampBodyPayload,
	computeWebhookHmacSignature,
	hashWebhookUrlSecret,
} from './crypto.ts'
import type * as DispatchQueueProducerModule from './dispatch-queue-producer.ts'
import { retirePackageSlug } from '#worker/community/package-url.ts'
import { handleWebhookIngressRequest } from './http.ts'
import {
	disableEnablement,
	insertEnablement,
	pauseEnablement,
	resumeEnablement,
} from '#worker/enablements/repo.ts'
import { encryptWebhookVerificationSnapshot } from './hmac-rotation.ts'
import { mintPackageOwnedWebhookHmacCiphertext } from './signing-secret.ts'
import {
	webhookHmacSecretRotationGraceMs,
	webhookRateLimitConfig,
} from './types.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	ensureSavedPackageOwnerSettingColumns,
	ensureSavedPackageInternetVisibleColumn,
} from '#worker/package-registry/internet-visible-column-test-schema.ts'
import { ensureSoftDeleteTestColumns } from '#worker/soft-delete/test-schema.ts'
import {
	consoleError,
	consoleInfo,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'

import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyWebhookUrlForUser, mintWebhookUrlForUser } from './service.ts'
import { communityForksTableSql } from '#worker/community/community-forks-test-schema.ts'

const mocks = vi.hoisted(() => ({
	enqueueWebhookDispatch: vi.fn(),
	invokePackageExport: vi.fn(),
	loadPackageManifestBySourceId: vi.fn(),
	resolveSecret: vi.fn(),
}))

vi.mock('#worker/package-invocations/service.ts', async () => {
	const actual = await vi.importActual<typeof PackageInvocationServiceModule>(
		'#worker/package-invocations/service.ts',
	)
	return {
		...actual,
		invokePackageExport: (...args: Array<unknown>) =>
			mocks.invokePackageExport(...args),
	}
})

vi.mock('#worker/package-registry/source.ts', async () => {
	const { createSubscriptionDiscoverySourceMocks } =
		await import('#worker/test-support/package-subscription-source-mocks.ts')
	return createSubscriptionDiscoverySourceMocks(
		mocks.loadPackageManifestBySourceId,
	)
})

vi.mock('#worker/secrets/service.ts', () => ({
	resolveSecret: (...args: Array<unknown>) => mocks.resolveSecret(...args),
	findSecretForUse: async (input: unknown) => {
		const resolved = await mocks.resolveSecret(input)
		const { value: _value, ...found } = resolved
		return { found, readValue: async () => resolved }
	},
}))

vi.mock('./dispatch-queue-producer.ts', async () => {
	const actual = await vi.importActual<typeof DispatchQueueProducerModule>(
		'./dispatch-queue-producer.ts',
	)
	return {
		...actual,
		enqueueWebhookDispatch: (...args: Array<unknown>) =>
			mocks.enqueueWebhookDispatch(...args),
	}
})

const handledResponse = {
	status: 200,
	body: { ok: true, result: { handled: true } },
}

function createHashedIdempotencyExportMock() {
	const ledger = new Map<string, ResolvableInvocationRecord>()
	let exportInvocations = 0
	const implementation = async (input: {
		request: PackageInvocationRequest
	}) => {
		const key = input.request.idempotencyKey
		if (!key) {
			exportInvocations += 1
			return handledResponse
		}
		const ignoreParams = input.request.idempotencyParamsHash === 'ignore'
		const requestHash = await createRequestHash({
			packageId: input.request.packageIdOrKodyId,
			exportName: input.request.exportName,
			params: ignoreParams ? undefined : input.request.params,
			source: input.request.source ?? null,
			topic: input.request.topic ?? null,
		})
		const existing = ledger.get(key)
		if (existing) {
			return resolveExistingInvocation({
				record: existing,
				requestHash,
				idempotencyKey: key,
				paramsHash: ignoreParams ? 'ignore' : 'include',
			})
		}
		exportInvocations += 1
		ledger.set(key, {
			requestHash,
			status: 'completed',
			storedResponse: handledResponse,
		})
		return handledResponse
	}
	mocks.invokePackageExport.mockImplementation(implementation)
	return {
		get exportInvocations() {
			return exportInvocations
		},
	}
}

async function ensureSchema(db: D1Database) {
	await ensureUsersTestSchema({ db })
	await db.prepare(entitySourcesTableSql).run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS saved_packages (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				name TEXT NOT NULL,
				kody_id TEXT NOT NULL,
				description TEXT NOT NULL,
				tags_json TEXT NOT NULL DEFAULT '[]',
				search_text TEXT,
				source_id TEXT NOT NULL,
				has_app INTEGER NOT NULL DEFAULT 0,
				has_skills INTEGER NOT NULL DEFAULT 0,
				hidden INTEGER NOT NULL DEFAULT 0,
				is_private INTEGER NOT NULL DEFAULT 1,
				is_internet_visible INTEGER NOT NULL DEFAULT 0,
				locked_at TEXT,
				deleted_at TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await ensureSavedPackageInternetVisibleColumn(db)
	await ensureSavedPackageOwnerSettingColumns(db)
	for (const [table, slugColumn] of [
		['package_slug_redirects', 'old_slug'],
		['package_kody_id_redirects', 'old_kody_id'],
	] as const) {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ${table} (
					user_id TEXT NOT NULL,
					${slugColumn} TEXT NOT NULL,
					package_id TEXT NOT NULL,
					created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
					PRIMARY KEY (user_id, ${slugColumn})
				)`,
			)
			.run()
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS package_owner_redirects (
				old_owner_id TEXT NOT NULL,
				old_slug TEXT NOT NULL,
				package_id TEXT NOT NULL,
				transfer_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (old_owner_id, old_slug)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS webhook_endpoints (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				webhook_name TEXT NOT NULL,
				url_secret_hash TEXT NOT NULL,
				url_secret_encrypted TEXT,
				hmac_secret_encrypted TEXT,
				hmac_secret_name TEXT,
				legacy_hmac_pin_json TEXT,
				hmac_credential_id TEXT,
				hmac_verification_secret_encrypted TEXT,
				previous_url_secret_hash TEXT,
				previous_url_secret_expires_at TEXT,
				previous_hmac_secret_name TEXT,
				previous_hmac_credential_id TEXT,
				previous_hmac_secret_encrypted TEXT,
				previous_hmac_secret_expires_at TEXT,
				deleted_at TEXT,
				instance_label TEXT,
				created_at TEXT NOT NULL,
				rotated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db.prepare(communityForksTableSql).run()
	await ensureSoftDeleteTestColumns(db)
}

const urlSecret = 'url-secret-plain'
const hmacSecret = 'hmac-shared-secret'
const githubVerification = {
	type: 'hmac-sha256',
	header: 'x-hub-signature-256',
	secretName: 'githubWebhookSecret',
	encoding: 'hex',
	prefix: 'sha256=',
} as const

/** Default signing secret of each minted endpoint, by webhook name. */
const defaultSigningSecrets = new Map<string, string>()

/** Mints an endpoint with its default signing secret, turned on by its owner. */
async function mintWebhook(input: {
	userId: string
	webhookName: string
	urlSecret?: string
	enablementState?: 'on' | 'off'
	previousUrlSecret?: string
	previousExpiresAt?: string
}) {
	const now = '2026-07-24T00:00:00.000Z'
	const orgId = ownerIdFromStored(input.userId)
	const endpointId = `mint-${input.webhookName}`
	const signingSecret = await mintPackageOwnedWebhookHmacCiphertext({
		env,
		userId: orgId,
		endpointId,
	})
	defaultSigningSecrets.set(input.webhookName, signingSecret.plaintext)
	await env.APP_DB.prepare(
		`INSERT INTO webhook_endpoints (
			id, user_id, package_id, webhook_name, url_secret_hash,
			hmac_secret_encrypted, previous_url_secret_hash,
			previous_url_secret_expires_at, created_at, rotated_at
		) VALUES (?, ?, 'pkg-1', ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			endpointId,
			input.userId,
			input.webhookName,
			await hashWebhookUrlSecret(input.urlSecret ?? urlSecret),
			signingSecret.encrypted,
			input.previousUrlSecret
				? await hashWebhookUrlSecret(input.previousUrlSecret)
				: null,
			input.previousExpiresAt ?? null,
			now,
			now,
		)
		.run()
	const enablement = await insertEnablement({
		db: env.APP_DB,
		enablement: {
			orgId,
			packageId: 'pkg-1',
			triggerKind: 'webhook',
			triggerName: input.webhookName,
			instanceId: endpointId,
			enablerUserId: input.userId,
			origin: 'enabled',
		},
	})
	if (input.enablementState === 'off') {
		await disableEnablement({
			db: env.APP_DB,
			orgId,
			id: enablement.id,
		})
	}
	return enablement
}

async function seedWebhookPackageSource(input: {
	sourceId: string
	packageId: string
	userId: string
	name: string
	kodyId: string
}) {
	const { sourceId, packageId, userId, name, kodyId } = input
	const publishedCommit = 'commit-1'
	const manifestPath = 'package.json'
	const now = '2026-07-24T00:00:00.000Z'
	await env.APP_DB.prepare(
		`INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			manifest_path, created_at, updated_at
		) VALUES (?, ?, 'package', ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			sourceId,
			userId,
			packageId,
			sourceId,
			publishedCommit,
			manifestPath,
			now,
			now,
		)
		.run()
	await env.BUNDLE_ARTIFACTS_KV.put(
		buildPublishedSourceManifestSnapshotKvKey({ sourceId, publishedCommit }),
		JSON.stringify({
			version: 1,
			sourceId,
			publishedCommit,
			manifestPath,
			manifestContent: JSON.stringify({
				name,
				exports: { '.': './src/index.ts' },
				kody: { id: kodyId, description: 'Webhook fixture' },
			}),
			createdAt: now,
		}),
	)
	await writePublishedCredentialNeeds({
		env,
		sourceId,
		publishedCommit,
		needs: [],
	})
}

async function setupOwnerWithWebhooks(webhookNames: Array<string>) {
	await ensureSchema(env.APP_DB)
	await ensureOrgsTestSchema(env.APP_DB)
	for (const table of [
		'webhook_endpoints',
		'saved_packages',
		'entity_sources',
		'users',
		'handles',
		'org_memberships',
		'orgs',
		'package_slug_redirects',
		'package_kody_id_redirects',
		'package_owner_redirects',
		'enablements',
		'credential_mappings',
		'community_forks',
	]) {
		await env.APP_DB.prepare(`DELETE FROM ${table}`).run()
	}
	const userId = testStableUserIdFromEmail('alice@example.com')
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO users (username, email, password_hash, stable_user_id)
		VALUES ('alice', 'alice@example.com', 'hash', ?)`,
	)
		.bind(userId)
		.run()
	await provisionPersonalOrg(env.APP_DB, {
		stableUserId: userId,
		username: 'alice',
		plan: 'max',
	})
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, source_id,
			has_app, hidden, is_private, created_at, updated_at
		) VALUES (
			'pkg-1', ?, '@alice/sentry-bridge', 'sentry-bridge', 'Sentry bridge',
			'[]', 'src-1', 0, 0, 1, '2026-07-24T00:00:00.000Z', '2026-07-24T00:00:00.000Z'
		)`,
	)
		.bind(userId)
		.run()
	await seedWebhookPackageSource({
		sourceId: 'src-1',
		packageId: 'pkg-1',
		userId,
		name: '@alice/sentry-bridge',
		kodyId: 'sentry-bridge',
	})
	await clearRunRecords({ env, userId: ownerIdFromStored(userId) })
	for (const webhookName of webhookNames) {
		await mintWebhook({ userId, webhookName })
	}
	mocks.enqueueWebhookDispatch.mockResolvedValue(undefined)
	mocks.invokePackageExport.mockResolvedValue(handledResponse)
	return userId
}

async function setWebhookNeedMapping(
	userId: string,
	key: string,
	credentialIds: Array<string> = ['mapped-key'],
) {
	await env.APP_DB.prepare(
		`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		 VALUES (?, ?, 'pkg-1', ?, 'org', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
		 ON CONFLICT(id) DO UPDATE SET credential_ids_json = excluded.credential_ids_json`,
	)
		.bind(`mapping-${key}`, userId, key, JSON.stringify(credentialIds))
		.run()
}

/** Leaves the mapped Key as the only signing secret. */
async function useMappedSecret(
	webhookName: string,
	userId: string,
	key: string = githubVerification.secretName,
) {
	await setWebhookNeedMapping(userId, key)
	defaultSigningSecrets.delete(webhookName)
	await env.APP_DB.prepare(
		`UPDATE webhook_endpoints SET hmac_secret_encrypted = NULL WHERE id = ?`,
	)
		.bind(`mint-${webhookName}`)
		.run()
}

async function enablementIdOf(webhookName: string) {
	const row = await env.APP_DB.prepare(
		`SELECT id FROM enablements WHERE instance_id = ?`,
	)
		.bind(`mint-${webhookName}`)
		.first<{ id: string }>()
	if (!row) throw new Error(`No enablement for ${webhookName}.`)
	return row.id
}

function suspendOwner(userId: string, at: string) {
	return env.APP_DB.prepare(
		`UPDATE users SET suspended_at = ? WHERE stable_user_id = ?`,
	)
		.bind(at, userId)
		.run()
}

const secretLookup = (value: string | null) => ({
	found: value !== null,
	value,
	scope: value === null ? null : 'user',
	allowedHosts: [],
	allowedPackages: [],
})

function mockSecretValue(value: string | null) {
	mocks.resolveSecret.mockResolvedValue(secretLookup(value))
}

type WebhookDeclaration = { name: string } & {
	[
		K in
			| 'responseMode'
			| 'inputMode'
			| 'rateLimitPerMinute'
			| 'verification'
			| 'replay'
			| 'challenge'
	]?: NonNullable<PackageWebhookManifestEntry[K]>
}

function declareWebhook(input: WebhookDeclaration) {
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@alice/sentry-bridge',
			exports: {
				'./handle-sentry-webhook': './src/handle-sentry-webhook.ts',
			},
			kody: {
				id: 'sentry-bridge',
				description: 'Sentry bridge',
				webhooks: [
					{
						export: './handle-sentry-webhook',
						responseMode: 'ack',
						...input,
					},
				],
			},
		},
	})
}

function encodeBytes(bytes: Uint8Array) {
	return bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer
}

function encodeBody(text: string) {
	return encodeBytes(new TextEncoder().encode(text))
}

function sign(
	body: string | ArrayBuffer,
	prefix: string | null = 'sha256=',
	secret = hmacSecret,
) {
	return computeWebhookHmacSignature({
		algorithm: 'hmac-sha256',
		secret,
		body: typeof body === 'string' ? encodeBody(body) : body,
		encoding: 'hex',
		prefix: prefix ?? undefined,
	})
}

async function sendWebhook(
	webhookName: string,
	init: {
		origin?: string
		packageSlug?: string
		method?: 'GET' | 'POST'
		query?: string
		urlSecret?: string
		body?: string | Uint8Array
		headers?: Record<string, string>
		/** Skips the endpoint's default `x-kody-signature`. */
		unsigned?: true
		db?: D1Database
	} = {},
) {
	const method = init.method ?? 'POST'
	const body = init.body ?? JSON.stringify({ hello: 'world' })
	const signingSecret = defaultSigningSecrets.get(webhookName)
	const headers = { ...init.headers }
	if (
		method === 'POST' &&
		signingSecret &&
		!init.unsigned &&
		!('x-kody-signature' in headers)
	) {
		headers['x-kody-signature'] = await sign(
			typeof body === 'string' ? body : encodeBytes(body),
			'sha256=',
			signingSecret,
		)
	}
	const ctx = createExecutionContext()
	const response = await handleWebhookIngressRequest(
		new Request(
			`${init.origin ?? 'https://test.kody.dev'}/@alice/webhooks/${init.packageSlug ?? 'sentry-bridge'}/${webhookName}/${init.urlSecret ?? urlSecret}${init.query ? `?${init.query}` : ''}`,
			method === 'GET'
				? { method }
				: {
						method,
						headers: { 'content-type': 'application/json', ...headers },
						body: body as BodyInit,
					},
		),
		init.db ? { ...env, APP_DB: init.db } : env,
		ctx,
	)
	await waitOnExecutionContext(ctx)
	return response
}

const accountDeletionRead = /SELECT deleting_at, stable_user_id/
const accountSuspensionRead = /SELECT suspended_at FROM users/
const enablementPresenceRead = /FROM enablements[^]*disabled_at IS NOT NULL/

/** The test database, running `before` ahead of each read whose SQL matches. */
function dbWithReadHook(before: (sql: string) => Promise<void> | void) {
	return new Proxy(env.APP_DB, {
		get(db, property) {
			if (property !== 'prepare') {
				const value: unknown = Reflect.get(db, property, db)
				return typeof value === 'function' ? value.bind(db) : value
			}
			return (sql: string) => {
				const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
					new Proxy(statement, {
						get(target, key) {
							if (key === 'bind') {
								return (...values: Array<unknown>) =>
									wrap(target.bind(...values))
							}
							if (key === 'first') {
								return async () => {
									await before(sql)
									return await target.first()
								}
							}
							const value: unknown = Reflect.get(target, key, target)
							return typeof value === 'function' ? value.bind(target) : value
						},
					})
				return wrap(db.prepare(sql))
			}
		},
	})
}

async function statusOf(...args: Parameters<typeof sendWebhook>) {
	return (await sendWebhook(...args)).status
}

type EnqueuedMessage = {
	deliveryId: string
	endpoint: { userId: string }
	payloadKvKey?: string
	callerIdempotency?: true
	params: {
		webhook: { packageKodyId: string; name: string }
		request: { body: string; json: unknown; headers?: Record<string, string> }
	}
}

type InvokedRequest = {
	params: Record<string, unknown> & {
		webhook: { name: string; receivedAt: string }
		request: { json: unknown; headers?: Record<string, string> }
	}
	idempotencyKey: string
	idempotencyParamsHash?: 'ignore'
	idempotencyHashParams?: Record<string, unknown>
}

const enqueued = (index: number): EnqueuedMessage =>
	mocks.enqueueWebhookDispatch.mock.calls[index]![0].message
const invoked = (index: number): InvokedRequest =>
	mocks.invokePackageExport.mock.calls.at(index)![0].request

async function listDeliveries(userId: string, webhookName: string) {
	const page = await listRunRecords({
		env,
		userId: ownerIdFromStored(userId),
		filter: { surface: 'webhook' },
		limit: 100,
	})
	return page.runs.filter((run) => run.name === webhookName)
}

test('package-centered webhook ingress auth, HMAC, size cap, ack/sync, and isolation', async () => {
	const userId = await setupOwnerWithWebhooks(['sentry', 'sync-hook'])
	await mintWebhook({
		userId,
		webhookName: 'disabled',
		enablementState: 'off',
	})
	await useMappedSecret('sentry', userId)
	declareWebhook({ name: 'sentry', verification: githubVerification })
	mockSecretValue(hmacSecret)

	const body = JSON.stringify({ event: 'push' })
	const signature = await sign(body)
	const signed = { body, headers: { 'x-hub-signature-256': signature } }

	expect(await statusOf('sentry', signed)).toBe(202)
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(1)
	expect(enqueued(0).endpoint.userId).toBe(userId)
	expect(enqueued(0).params.webhook).toEqual({
		packageKodyId: 'sentry-bridge',
		name: 'sentry',
		receivedAt: expect.any(String),
	})
	expect(enqueued(0).params.request.json).toBeNull()
	expect(enqueued(0).params.request.body).toBe(body)
	expect(enqueued(0).payloadKvKey).toBeUndefined()

	const signedBody = async (text: string) => ({
		body: text,
		headers: { 'x-hub-signature-256': await sign(text) },
	})
	const midSizeBody = JSON.stringify({ payload: 'x'.repeat(70_000) })
	expect(await statusOf('sentry', await signedBody(midSizeBody))).toBe(202)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(enqueued(1).payloadKvKey).toBeUndefined()
	expect(enqueued(1).params.request.json).toBeNull()

	const largeBody = JSON.stringify({ payload: 'y'.repeat(140_000) })
	expect(await statusOf('sentry', await signedBody(largeBody))).toBe(202)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(3)
	const large = enqueued(2)
	expect(large.params.request.body).toBe('')
	expect(large.params.request.json).toBeNull()
	expect(large.payloadKvKey).toBe(
		`webhook-dispatch-payload:v1:${large.endpoint.userId}:${large.deliveryId}`,
	)
	expect(await env.BUNDLE_ARTIFACTS_KV.get(large.payloadKvKey!)).toBe(largeBody)

	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })
	const sync = await sendWebhook('sync-hook', {
		body: JSON.stringify({ sync: true }),
	})
	expect(sync.status).toBe(200)
	await expect(sync.json()).resolves.toEqual({
		ok: true,
		result: { handled: true },
	})
	expect((await listDeliveries(userId, 'sync-hook'))[0]?.status).toBe('success')

	expect(await statusOf('sentry', { urlSecret: 'wrong' })).toBe(404)
	expect(await statusOf('disabled')).toBe(404)
	expect(await listDeliveries(userId, 'disabled')).toEqual([])
	expect(await statusOf('never-minted')).toBe(404)

	declareWebhook({ name: 'sentry', verification: githubVerification })
	expect(
		await statusOf('sentry', {
			body,
			headers: { 'x-hub-signature-256': 'sha256=00' },
		}),
	).toBe(401)

	mocks.resolveSecret.mockResolvedValueOnce(secretLookup(null))
	expect(await statusOf('sentry', signed)).toBe(401)
	expect(
		(await listDeliveries(userId, 'sentry')).some(
			(run) =>
				run.status === 'error' &&
				typeof run.errorMessage === 'string' &&
				run.errorMessage.startsWith('verification_secret_unmapped:'),
		),
	).toBe(true)

	// Removed from manifest → 404
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@alice/sentry-bridge',
			exports: { '.': './index.ts' },
			kody: { id: 'sentry-bridge', description: 'Sentry bridge' },
		},
	})
	expect(await statusOf('sentry')).toBe(404)
})

test('a webhook cannot verify with a secret its package may not read (#3245)', async () => {
	const userId = await setupOwnerWithWebhooks(['sentry'])
	await useMappedSecret('sentry', userId)
	declareWebhook({ name: 'sentry', verification: githubVerification })
	mocks.resolveSecret.mockResolvedValue({
		...secretLookup(hmacSecret),
		allowedPackages: ['pkg-other'],
	})
	await env.APP_DB.prepare(
		`INSERT INTO community_forks (
			id, listing_id, forker_user_id, origin_commit, forked_package_id,
			forked_source_id, target_kody_id
		) VALUES ('fork-1', 'listing-1', ?, 'origin', 'pkg-1', 'src-1', 'sentry-bridge')`,
	)
		.bind(userId)
		.run()
	const body = JSON.stringify({ event: 'push' })
	const signed = {
		body,
		headers: { 'x-hub-signature-256': await sign(body) },
	}

	expect(await statusOf('sentry', signed)).toBe(401)
	expect(mocks.enqueueWebhookDispatch).not.toHaveBeenCalled()
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()

	await env.APP_DB.prepare(
		`UPDATE community_forks SET adopted_at = ? WHERE id = 'fork-1'`,
	)
		.bind(new Date().toISOString())
		.run()
	expect(await statusOf('sentry', signed)).toBe(401)
	expect(mocks.enqueueWebhookDispatch).not.toHaveBeenCalled()

	mocks.resolveSecret.mockResolvedValue({
		...secretLookup(hmacSecret),
		allowedPackages: ['pkg-other', 'pkg-1'],
	})
	expect(await statusOf('sentry', signed)).toBe(202)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(1)
})

test('webhook ingress follows a package slug redirect after a rename', async () => {
	const userId = await setupOwnerWithWebhooks(['sentry'])
	declareWebhook({ name: 'sentry' })
	await env.APP_DB.prepare(
		`UPDATE saved_packages
		SET name = '@alice/error-bridge', kody_id = 'error-bridge'
		WHERE id = 'pkg-1'`,
	).run()

	expect(await statusOf('sentry')).toBe(404)
	await retirePackageSlug({
		db: env.APP_DB,
		userId,
		packageId: 'pkg-1',
		oldSlug: 'sentry-bridge',
		newSlug: 'error-bridge',
	})

	expect(await statusOf('sentry')).toBe(202)
	expect(await statusOf('sentry', { packageSlug: 'error-bridge' })).toBe(202)
	expect(enqueued(0).params.webhook.packageKodyId).toBe('error-bridge')
	expect(await statusOf('sentry', { urlSecret: 'wrong' })).toBe(404)
	expect(await statusOf('sentry', { packageSlug: 'never-existed' })).toBe(404)
})

test('webhook delivery records real startedAt duration and explicit delivered outcome with handler result', async () => {
	const userId = await setupOwnerWithWebhooks(['sync-hook'])
	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })

	vi.useFakeTimers({ shouldAdvanceTime: true })
	let releaseHandler!: () => void
	const handlerGate = new Promise<void>((resolve) => {
		releaseHandler = resolve
	})
	mocks.invokePackageExport.mockImplementation(async () => {
		await handlerGate
		return handledResponse
	})

	const responsePromise = sendWebhook('sync-hook', {
		body: JSON.stringify({ sync: true }),
	})
	await vi.waitFor(() => mocks.invokePackageExport.mock.calls.length === 1)
	await vi.advanceTimersByTimeAsync(25)
	releaseHandler()
	const response = await responsePromise
	vi.useRealTimers()
	expect(response.status).toBe(200)

	const delivered = (await listDeliveries(userId, 'sync-hook'))[0]
	expect(delivered?.status).toBe('success')
	expect(delivered?.startedAt).toBe(invoked(0).params.webhook.receivedAt)
	expect(delivered?.durationMs).toBeGreaterThan(0)
	expect(delivered?.metadata).toMatchObject({
		outcome: 'delivered',
		httpStatus: 200,
		result: { handled: true },
	})
})

test('webhook delivery records explicit rejected and failed outcomes', async () => {
	const userId = await setupOwnerWithWebhooks(['sync-hook'])
	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })
	const findOutcome = async (outcome: string) =>
		(await listDeliveries(userId, 'sync-hook')).find(
			(run) => run.metadata?.['outcome'] === outcome,
		)

	expect(
		await statusOf('sync-hook', {
			body: new Uint8Array(1024 * 1024 + 1),
			headers: { 'content-type': 'application/octet-stream' },
		}),
	).toBe(413)
	expect((await findOutcome('rejected'))?.metadata).toMatchObject({
		outcome: 'rejected',
		httpStatus: 413,
	})

	mocks.invokePackageExport.mockResolvedValue({
		status: 500,
		body: { ok: false },
	})
	expect(
		await statusOf('sync-hook', { body: JSON.stringify({ boom: true }) }),
	).toBe(502)
	const failed = await findOutcome('failed')
	expect(failed?.status).toBe('error')
	expect(failed?.metadata).toMatchObject({
		outcome: 'failed',
		httpStatus: 502,
	})
})

test('a sync webhook whose package was refused for credential placement returns a safe cause', async () => {
	const userId = await setupOwnerWithWebhooks(['sync-hook'])
	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })
	mocks.invokePackageExport.mockResolvedValue({
		status: 500,
		body: {
			ok: false,
			error: {
				code: 'execution_failed',
				message:
					'Error: Secret "clerkReviewUserId" cannot be sent to host "api.example.com" over plain HTTP. The fetch gateway fills secrets only over HTTPS. Use an https:// URL. (credential_placement_refused, slot "clerkReviewUserId")',
				details: { stack: 'at reviewTicket (index.ts:12:3)' },
			},
			logs: ['upstream https://api.clerk.com/v1/users'],
		},
	})

	const response = await sendWebhook('sync-hook', {
		body: JSON.stringify({ ticket: 1 }),
	})
	expect(response.status).toBe(502)
	const body = (await response.json()) as { runId?: string }
	expect(body).toEqual({
		ok: false,
		error: {
			code: 'credential_placement_refused',
			message:
				'The package tried to send a credential (slot "clerkReviewUserId") to a host the credential does not allow, over plain HTTP, or in the URL host, so Kody refused the request. The package owner or the credential\'s owner needs to fix it.',
			slot: 'clerkReviewUserId',
		},
		runId: expect.any(String),
	})
	const serialized = JSON.stringify(body)
	expect(serialized).not.toContain('request body')
	expect(serialized).not.toContain('index.ts')
	expect(serialized).not.toContain('api.clerk.com')

	const failed = (await listDeliveries(userId, 'sync-hook')).find(
		(run) => run.metadata?.['outcome'] === 'failed',
	)
	expect(failed?.metadata).toMatchObject({ httpStatus: 502 })
	expect(body.runId).toBe(failed?.id)
	// The owner's webhook run keeps the stable code first, then the export's
	// own (sanitized) error so Activity says why it failed.
	expect(failed?.errorMessage).toMatch(
		/^credential_placement_refused: Error: Secret "clerkReviewUserId" cannot be sent/,
	)
	// Sync deliveries keep the interactive sandbox budget.
	expect(mocks.invokePackageExport.mock.calls.at(-1)?.[0]).not.toHaveProperty(
		'executorTimeoutMs',
	)
})

test('a sync webhook refused for body fill placement names the part and the run, never the value', async () => {
	const userId = await setupOwnerWithWebhooks(['sync-hook'])
	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })
	const requestCanary = 'webhook-request-canary-9f3c'
	const invocationCanary = 'invocation-error-canary-7b2e'
	const logCanary = 'invocation-log-canary-4d8a'
	mocks.invokePackageExport.mockResolvedValue({
		status: 500,
		body: {
			ok: false,
			error: {
				code: 'execution_failed',
				message: `Error: Credential "acmeApiKey" may not fill the body. ${invocationCanary} (credential_placement_refused, slot "acmeApiKey", part "body")`,
			},
			logs: [`POST https://api.acme.test/v1/items ${logCanary}`],
		},
	})

	const response = await sendWebhook('sync-hook', {
		body: JSON.stringify({ item: 1, token: requestCanary }),
	})
	expect(response.status).toBe(502)
	const body = (await response.json()) as {
		error: Record<string, unknown>
		runId?: string
	}
	expect(body.error).toMatchObject({
		code: 'credential_placement_refused',
		slot: 'acmeApiKey',
		part: 'body',
	})
	expect(body.error.message).toEqual(expect.stringContaining('acmeApiKey'))
	expect(body.error.message).toEqual(expect.stringContaining('request body'))
	const serialized = JSON.stringify(body)
	expect(serialized).not.toContain('api.acme.test')
	expect(serialized).not.toContain(requestCanary)
	expect(serialized).not.toContain(invocationCanary)
	expect(serialized).not.toContain(logCanary)

	const failed = (await listDeliveries(userId, 'sync-hook')).find(
		(run) => run.metadata?.['outcome'] === 'failed',
	)
	expect(failed?.id).toBeTruthy()
	expect(body.runId).toBe(failed?.id)
	expect(failed?.errorMessage).toMatch(
		/^credential_placement_refused: Error: Credential "acmeApiKey" may not fill the body\./,
	)
})

test('a sync webhook whose export failed returns a run reference with the generic cause', async () => {
	const userId = await setupOwnerWithWebhooks(['sync-hook'])
	declareWebhook({ name: 'sync-hook', responseMode: 'sync' })
	mocks.invokePackageExport.mockResolvedValue({
		status: 500,
		body: {
			ok: false,
			error: { code: 'execution_failed', message: 'Error: boom' },
		},
	})

	const response = await sendWebhook('sync-hook', {
		body: JSON.stringify({ item: 1 }),
	})
	expect(response.status).toBe(502)
	const body = (await response.json()) as { runId?: string }
	const failed = (await listDeliveries(userId, 'sync-hook')).find(
		(run) => run.metadata?.['outcome'] === 'failed',
	)
	expect(body).toEqual({
		ok: false,
		error: {
			code: 'invocation_failed',
			message:
				'Bound package export invocation failed. The package owner can open this run in Activity to see why.',
		},
		runId: failed?.id,
	})
	expect(JSON.stringify(body)).not.toContain('boom')
})

test('webhook ingress rejects suspended owners before any dispatch', async () => {
	const userId = await setupOwnerWithWebhooks(['ack-hook', 'sync-hook'])
	await suspendOwner(userId, '2026-09-23T00:00:00.000Z')

	for (const hook of [
		{ name: 'ack-hook', responseMode: 'ack' as const },
		{ name: 'sync-hook', responseMode: 'sync' as const },
	]) {
		declareWebhook(hook)
		const response = await sendWebhook(hook.name)
		expect(response.status).toBe(403)
		await expect(response.json()).resolves.toMatchObject({
			ok: false,
			error: { code: 'account_suspended' },
		})
		const deliveries = await listDeliveries(userId, hook.name)
		expect(deliveries[0]?.metadata).toMatchObject({
			outcome: 'rejected',
			httpStatus: 403,
		})
		expect(deliveries[0]?.errorMessage).toBe('account_suspended')
	}
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()
	expect(mocks.enqueueWebhookDispatch).not.toHaveBeenCalled()
})

test('webhook ingress reads the manifest and account states side by side', async () => {
	await setupOwnerWithWebhooks(['ack-hook'])
	declareWebhook({ name: 'ack-hook' })
	const manifestStarted = Promise.withResolvers<void>()
	const presenceStarted = Promise.withResolvers<void>()
	const suspensionStarted = Promise.withResolvers<void>()
	const deletionStarted = Promise.withResolvers<void>()
	const loadManifest =
		mocks.loadPackageManifestBySourceId.getMockImplementation()!
	const overlapped: Array<string> = []
	// Each read of a pair stays open until the other starts, so neither order
	// of running them one after the other passes.
	const startsDuring = async (name: string, other: Promise<void>) => {
		const started = await Promise.race([
			other.then(() => true),
			new Promise<false>((resolve) => setTimeout(resolve, 1_000, false)),
		])
		if (started) overlapped.push(name)
	}

	mocks.loadPackageManifestBySourceId.mockImplementation(async (...args) => {
		manifestStarted.resolve()
		await startsDuring('presence', presenceStarted.promise)
		return await loadManifest(...args)
	})
	const db = dbWithReadHook(async (sql) => {
		if (enablementPresenceRead.test(sql)) {
			presenceStarted.resolve()
			await startsDuring('manifest', manifestStarted.promise)
		}
		if (accountSuspensionRead.test(sql)) {
			suspensionStarted.resolve()
			await startsDuring('deletion', deletionStarted.promise)
		}
		if (accountDeletionRead.test(sql)) {
			deletionStarted.resolve()
			await startsDuring('suspension', suspensionStarted.promise)
		}
	})

	expect(await statusOf('ack-hook', { db })).toBe(202)
	expect(overlapped.sort()).toEqual([
		'deletion',
		'manifest',
		'presence',
		'suspension',
	])
})

test('a deleting owner answers 409 ahead of a suspension or a failed suspension read, which fails the request on its own', async () => {
	const userId = await setupOwnerWithWebhooks(['ack-hook'])
	declareWebhook({ name: 'ack-hook' })
	const unhandled: Array<unknown> = []
	const onUnhandled = (event: PromiseRejectionEvent) => {
		unhandled.push(event.reason)
	}
	addEventListener('unhandledrejection', onUnhandled)
	// Suspension fails at once while the deletion read is still running.
	const db = dbWithReadHook(async (sql) => {
		if (accountSuspensionRead.test(sql)) {
			throw new Error('suspension read failed')
		}
		if (accountDeletionRead.test(sql)) {
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
	})

	await expect(sendWebhook('ack-hook', { db })).rejects.toThrow(
		'suspension read failed',
	)

	await suspendOwner(userId, '2026-09-23T00:00:00.000Z')
	await env.APP_DB.prepare(
		`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
	)
		.bind('2026-09-23T00:00:00.000Z', userId)
		.run()
	for (const attemptDb of [db, undefined]) {
		const response = await sendWebhook('ack-hook', { db: attemptDb })
		expect(response.status).toBe(409)
		await expect(response.json()).resolves.toMatchObject({
			error: { code: 'account_deleting' },
		})
	}
	removeEventListener('unhandledrejection', onUnhandled)
	expect(unhandled).toEqual([])
	expect(mocks.enqueueWebhookDispatch).not.toHaveBeenCalled()
})

test('a manifest failure is reported for a webhook that is on, never for one that is off', async () => {
	const userId = await setupOwnerWithWebhooks(['on-hook'])
	await mintWebhook({ userId, webhookName: 'off-hook', enablementState: 'off' })
	mocks.loadPackageManifestBySourceId.mockRejectedValue(
		new Error('manifest load failed'),
	)
	const reports = () =>
		consoleInfo.mock.calls.filter(([line]) =>
			String(line).includes('load-webhook-declared-manifest'),
		).length

	expect(await statusOf('off-hook')).toBe(404)
	expect(reports()).toBe(0)
	expect(await listDeliveries(userId, 'off-hook')).toEqual([])

	expect(await statusOf('on-hook')).toBe(404)
	expect(reports()).toBe(1)
})

test('a webhook that declares no verification runs on its URL secret alone, with no signature', async () => {
	const userId = await setupOwnerWithWebhooks(['plain', 'plain-sync'])
	const body = JSON.stringify({ event: 'ping' })

	declareWebhook({ name: 'plain-sync', responseMode: 'sync' })
	const sync = await sendWebhook('plain-sync', { body, unsigned: true })
	expect(sync.status).toBe(200)
	await expect(sync.json()).resolves.toEqual({
		ok: true,
		result: { handled: true },
	})
	expect(mocks.invokePackageExport).toHaveBeenCalledTimes(1)
	expect(invoked(-1).params.request.json).toEqual({ event: 'ping' })
	expect((await listDeliveries(userId, 'plain-sync'))[0]).toMatchObject({
		status: 'success',
	})

	declareWebhook({ name: 'plain' })
	expect(await statusOf('plain', { body, unsigned: true })).toBe(202)
	// A stray signature header is ignored, as it was before signatures existed.
	expect(
		await statusOf('plain', {
			body,
			headers: { 'x-kody-signature': await sign(body, 'sha256=', 'wrong') },
		}),
	).toBe(202)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	const urlSecretOnlyLogs = () =>
		consoleInfo.mock.calls.filter(
			([message]) => message === 'webhook-url-secret-only-authenticated',
		)
	expect(urlSecretOnlyLogs()).toHaveLength(3)
	expect(urlSecretOnlyLogs()[2]?.[1]).toMatchObject({
		endpointId: 'mint-plain',
		webhookName: 'plain',
	})

	expect(
		await statusOf('plain', { body, unsigned: true, urlSecret: 'wrong' }),
	).toBe(404)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(urlSecretOnlyLogs()).toHaveLength(3)
	expect(
		(await listDeliveries(userId, 'plain')).filter(
			(run) => run.status === 'error',
		),
	).toEqual([])
})

test('explicit url-secret verification runs on the URL secret; a declared HMAC scheme never falls back to it', async () => {
	const userId = await setupOwnerWithWebhooks(['explicit', 'signed'])
	const body = JSON.stringify({ event: 'ping' })

	declareWebhook({ name: 'explicit', verification: { type: 'url-secret' } })
	expect(await statusOf('explicit', { body, unsigned: true })).toBe(202)
	expect(
		await statusOf('explicit', {
			body,
			headers: { 'x-kody-signature': await sign(body, 'sha256=', 'wrong') },
		}),
	).toBe(202)
	expect(
		await statusOf('explicit', { body, unsigned: true, urlSecret: 'wrong' }),
	).toBe(404)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(
		consoleInfo.mock.calls.filter(
			([message]) => message === 'webhook-url-secret-only-authenticated',
		),
	).toEqual([])

	declareWebhook({
		name: 'signed',
		verification: {
			type: 'hmac-sha256',
			header: 'x-kody-signature',
			encoding: 'hex',
			prefix: 'sha256=',
		},
	})
	const unsigned = await sendWebhook('signed', { body, unsigned: true })
	expect(unsigned.status).toBe(401)
	expect(
		await statusOf('signed', {
			body,
			headers: { 'x-kody-signature': await sign(body, 'sha256=', 'wrong') },
		}),
	).toBe(401)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(
		(await listDeliveries(userId, 'signed')).map((run) => run.errorMessage),
	).toEqual(expect.arrayContaining(['missing_signature', 'invalid_signature']))
	expect(await statusOf('signed', { body })).toBe(202)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(3)
})

test('live undeclared webhooks (telegram-trigger telegram, feature-planner upload) keep delivering unchanged', async () => {
	const userId = await setupOwnerWithWebhooks(['telegram', 'upload'])
	const telegramUpdate = JSON.stringify({
		update_id: 1,
		message: { chat: { id: 7 }, text: '/start' },
	})
	// Telegram sends its own secret-token header and never signs the body.
	const telegramHeaders = {
		'content-type': 'application/json',
		'x-telegram-bot-api-secret-token': 'owner-chosen-token',
	}

	declareWebhook({ name: 'telegram' })
	expect(
		await statusOf('telegram', {
			body: telegramUpdate,
			headers: telegramHeaders,
			unsigned: true,
		}),
	).toBe(202)
	expect(enqueued(0).params.webhook.name).toBe('telegram')
	expect(enqueued(0).params.request.body).toBe(telegramUpdate)

	declareWebhook({
		name: 'upload',
		responseMode: 'sync',
		inputMode: 'request',
	})
	const upload = await sendWebhook('upload', {
		body: 'title=Plan&notes=ship+it',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		unsigned: true,
	})
	expect(upload.status).toBe(200)
	await expect(upload.json()).resolves.toEqual({
		ok: true,
		result: { handled: true },
	})
	expect(mocks.invokePackageExport).toHaveBeenCalledTimes(1)

	expect(
		(await listDeliveries(userId, 'telegram')).map((run) => run.errorMessage),
	).not.toContain('missing_signature')
	expect((await listDeliveries(userId, 'upload'))[0]).toMatchObject({
		status: 'success',
	})

	// Declaring a signing scheme on the same URL never falls back to the URL
	// secret, even when the provider's own secret header is present.
	declareWebhook({
		name: 'telegram',
		verification: {
			type: 'hmac-sha256',
			header: 'x-kody-signature',
			encoding: 'hex',
			prefix: 'sha256=',
		},
	})
	expect(
		await statusOf('telegram', {
			body: telegramUpdate,
			headers: telegramHeaders,
			unsigned: true,
		}),
	).toBe(401)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(1)
})

test('a mapped verification.secretName wins over the stored generated secret, on the same URL', async () => {
	const userId = await setupOwnerWithWebhooks(['stripe'])
	const generated = defaultSigningSecrets.get('stripe')!
	defaultSigningSecrets.delete('stripe')
	declareWebhook({
		name: 'stripe',
		verification: {
			type: 'hmac-sha256',
			header: 'stripe-signature',
			secretName: 'stripeWebhookSecretCancelFarewell',
			encoding: 'hex',
			signedPayload: 'timestamp.body',
		},
		replay: {
			timestampHeader: 'Stripe-Signature',
			timestampFormat: 'stripe-signature',
			toleranceSeconds: 300,
		},
	})
	await setWebhookNeedMapping(userId, 'stripeWebhookSecretCancelFarewell')
	mockSecretValue(hmacSecret)
	const body = JSON.stringify({ type: 'customer.subscription.deleted' })
	const stripeSigned = async (secret: string) => {
		const seconds = Math.floor(Date.now() / 1000)
		const payload = buildWebhookTimestampBodyPayload({
			timestampToken: String(seconds),
			body: encodeBody(body),
		})
		return {
			body,
			headers: {
				'stripe-signature': `t=${seconds},v1=${await sign(payload, null, secret)}`,
			},
		}
	}

	expect(await statusOf('stripe', await stripeSigned(hmacSecret))).toBe(202)
	expect(mocks.resolveSecret).toHaveBeenCalledWith(
		expect.objectContaining({ name: 'stripeWebhookSecretCancelFarewell' }),
	)
	expect(await statusOf('stripe', await stripeSigned('not-the-secret'))).toBe(
		401,
	)

	// Senders already signing with the stored secret keep verifying.
	consoleWarn.mockImplementation(() => {})
	expect(await statusOf('stripe', await stripeSigned(generated))).toBe(202)
	expect(consoleWarn).toHaveBeenCalledWith(
		'webhook-signature-matched-stored-secret-not-declared',
		expect.objectContaining({
			endpointId: 'mint-stripe',
			secretName: 'stripeWebhookSecretCancelFarewell',
		}),
	)
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(consoleInfo).not.toHaveBeenCalledWith(
		'webhook-url-secret-only-authenticated',
		expect.anything(),
	)

	const endpoint = await env.APP_DB.prepare(
		`SELECT url_secret_hash FROM webhook_endpoints WHERE id = 'mint-stripe'`,
	).first<{ url_secret_hash: string }>()
	expect(endpoint?.url_secret_hash).toBe(await hashWebhookUrlSecret(urlSecret))
	expect(
		(await listDeliveries(userId, 'stripe')).map((run) => run.errorMessage),
	).toEqual(expect.arrayContaining(['invalid_signature']))
})

test('a mapped verification Key and the stored HMAC copy both verify on the same URL', async () => {
	const userId = await setupOwnerWithWebhooks(['mapped'])
	const stored = defaultSigningSecrets.get('mapped')!
	defaultSigningSecrets.delete('mapped')
	declareWebhook({ name: 'mapped', verification: githubVerification })
	const mapped = 'mapped-signing-secret'
	mocks.resolveSecret.mockImplementation(
		async (input: { credentialId?: string }) =>
			input.credentialId === 'mapped-key'
				? { ...secretLookup(mapped), credentialId: 'mapped-key' }
				: secretLookup(null),
	)
	consoleWarn.mockImplementation(() => {})
	const sendSigned = async (secret: string) => {
		const body = JSON.stringify({ event: 'delivery' })
		return statusOf('mapped', {
			body,
			headers: { 'x-hub-signature-256': await sign(body, 'sha256=', secret) },
		})
	}
	expect(await sendSigned(stored)).toBe(401)
	expect(mocks.resolveSecret).not.toHaveBeenCalled()
	expect(
		(await listDeliveries(userId, 'mapped')).map((run) => run.errorMessage),
	).toContain('verification_secret_unmapped:githubWebhookSecret')

	await setWebhookNeedMapping(userId, githubVerification.secretName)
	expect(await sendSigned(mapped)).toBe(202)
	expect(await sendSigned(stored)).toBe(202)
	expect(await sendSigned('unrelated')).toBe(401)
	expect(consoleWarn).toHaveBeenCalledWith(
		'webhook-signature-matched-stored-secret-not-declared',
		expect.objectContaining({ endpointId: 'mint-mapped' }),
	)
})

test('signing-secret rotation grace accepts the previous key for 24h, then rejects it', async () => {
	const userId = await setupOwnerWithWebhooks(['stripe-rotate'])
	await useMappedSecret('stripe-rotate', userId, 'stripeWebhookSecret')
	const orgId = ownerIdFromStored(userId)
	const previousSecret = 'stripe-signing-secret-v1'
	const currentSecret = 'stripe-signing-secret-v2'
	const snapshot = await encryptWebhookVerificationSnapshot({
		env,
		userId: orgId,
		endpointId: 'mint-stripe-rotate',
		plaintext: currentSecret,
	})
	const previousEncrypted = await encryptWebhookVerificationSnapshot({
		env,
		userId: orgId,
		endpointId: 'mint-stripe-rotate',
		plaintext: previousSecret,
	})
	const graceUntil = new Date(
		Date.now() + webhookHmacSecretRotationGraceMs,
	).toISOString()
	await env.APP_DB.prepare(
		`UPDATE webhook_endpoints
		 SET hmac_secret_name = ?,
			 hmac_verification_secret_encrypted = ?,
			 previous_hmac_secret_name = ?,
			 previous_hmac_secret_encrypted = ?,
			 previous_hmac_secret_expires_at = ?
		 WHERE id = ?`,
	)
		.bind(
			'stripeWebhookSecret',
			snapshot,
			'stripeWebhookSecret',
			previousEncrypted,
			graceUntil,
			'mint-stripe-rotate',
		)
		.run()
	declareWebhook({
		name: 'stripe-rotate',
		verification: {
			type: 'hmac-sha256',
			header: 'stripe-signature',
			secretName: 'stripeWebhookSecret',
			encoding: 'hex',
			signedPayload: 'timestamp.body',
		},
		replay: {
			timestampHeader: 'Stripe-Signature',
			timestampFormat: 'stripe-signature',
			toleranceSeconds: 300,
		},
	})
	mockSecretValue(currentSecret)
	const body = JSON.stringify({ type: 'invoice.paid' })
	const stripeSigned = async (secret: string) => {
		const seconds = Math.floor(Date.now() / 1000)
		const payload = buildWebhookTimestampBodyPayload({
			timestampToken: String(seconds),
			body: encodeBody(body),
		})
		return {
			body,
			headers: {
				'stripe-signature': `t=${seconds},v1=${await sign(payload, null, secret)}`,
			},
		}
	}

	expect(
		await statusOf('stripe-rotate', await stripeSigned(previousSecret)),
	).toBe(202)
	expect(
		await statusOf('stripe-rotate', await stripeSigned(currentSecret)),
	).toBe(202)
	expect(
		await statusOf(
			'stripe-rotate',
			await stripeSigned('unrelated-other-secret'),
		),
	).toBe(401)

	// Re-seed an already-expired previous after the current-key delivery
	// retired the live grace window early.
	await env.APP_DB.prepare(
		`UPDATE webhook_endpoints
		 SET previous_hmac_secret_name = ?,
			 previous_hmac_secret_encrypted = ?,
			 previous_hmac_secret_expires_at = ?
		 WHERE id = ?`,
	)
		.bind(
			'stripeWebhookSecret',
			previousEncrypted,
			new Date(Date.now() - 1_000).toISOString(),
			'mint-stripe-rotate',
		)
		.run()
	expect(
		await statusOf('stripe-rotate', await stripeSigned(previousSecret)),
	).toBe(401)
	expect(
		await statusOf('stripe-rotate', await stripeSigned(currentSecret)),
	).toBe(202)
})

test('sync rejected dispatch does not retire previous HMAC grace', async () => {
	const userId = await setupOwnerWithWebhooks(['stripe-sync-rotate'])
	await useMappedSecret('stripe-sync-rotate', userId, 'stripeWebhookSecret')
	const orgId = ownerIdFromStored(userId)
	const previousSecret = 'stripe-signing-secret-v1'
	const currentSecret = 'stripe-signing-secret-v2'
	const endpointId = 'mint-stripe-sync-rotate'
	const snapshot = await encryptWebhookVerificationSnapshot({
		env,
		userId: orgId,
		endpointId,
		plaintext: currentSecret,
	})
	const previousEncrypted = await encryptWebhookVerificationSnapshot({
		env,
		userId: orgId,
		endpointId,
		plaintext: previousSecret,
	})
	const graceUntil = new Date(
		Date.now() + webhookHmacSecretRotationGraceMs,
	).toISOString()
	await env.APP_DB.prepare(
		`UPDATE webhook_endpoints
		 SET hmac_secret_name = ?,
			 hmac_verification_secret_encrypted = ?,
			 previous_hmac_secret_name = ?,
			 previous_hmac_secret_encrypted = ?,
			 previous_hmac_secret_expires_at = ?
		 WHERE id = ?`,
	)
		.bind(
			'stripeWebhookSecret',
			snapshot,
			'stripeWebhookSecret',
			previousEncrypted,
			graceUntil,
			endpointId,
		)
		.run()
	declareWebhook({
		name: 'stripe-sync-rotate',
		responseMode: 'sync',
		verification: {
			type: 'hmac-sha256',
			header: 'stripe-signature',
			secretName: 'stripeWebhookSecret',
			encoding: 'hex',
			signedPayload: 'timestamp.body',
		},
		replay: {
			timestampHeader: 'Stripe-Signature',
			timestampFormat: 'stripe-signature',
			toleranceSeconds: 300,
		},
	})
	mockSecretValue(currentSecret)
	const body = JSON.stringify({ type: 'invoice.paid' })
	const stripeSigned = async (secret: string) => {
		const seconds = Math.floor(Date.now() / 1000)
		const payload = buildWebhookTimestampBodyPayload({
			timestampToken: String(seconds),
			body: encodeBody(body),
		})
		return {
			body,
			headers: {
				'stripe-signature': `t=${seconds},v1=${await sign(payload, null, secret)}`,
			},
		}
	}

	const enablementId = await enablementIdOf('stripe-sync-rotate')
	const removedAt = new Date().toISOString()
	expect(
		await pauseEnablement({
			db: env.APP_DB,
			orgId,
			id: enablementId,
			pause: { reason: 'org_access' },
		}),
	).toBe(true)
	await env.APP_DB.prepare(
		`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
	)
		.bind(removedAt, orgId, userId)
		.run()
	await env.APP_DB.prepare(
		`UPDATE grants SET deleted_at = ?
		 WHERE org_id = ? AND subject_type = 'user' AND subject_id = ?`,
	)
		.bind(removedAt, orgId, userId)
		.run()
	expect(
		await statusOf('stripe-sync-rotate', await stripeSigned(currentSecret)),
	).toBe(409)
	const afterReject = await env.APP_DB.prepare(
		`SELECT previous_hmac_secret_encrypted, previous_hmac_secret_expires_at
		 FROM webhook_endpoints WHERE id = ?`,
	)
		.bind(endpointId)
		.first<{
			previous_hmac_secret_encrypted: string | null
			previous_hmac_secret_expires_at: string | null
		}>()
	expect(afterReject?.previous_hmac_secret_encrypted).toBe(previousEncrypted)
	expect(afterReject?.previous_hmac_secret_expires_at).toBe(graceUntil)
	const pausedEnablement = await env.APP_DB.prepare(
		`SELECT state FROM enablements WHERE id = ?`,
	)
		.bind(enablementId)
		.first<{ state: string }>()
	expect(pausedEnablement?.state).toBe('paused')

	await env.APP_DB.prepare(
		`UPDATE org_memberships SET deleted_at = NULL WHERE org_id = ? AND user_id = ?`,
	)
		.bind(orgId, userId)
		.run()
	await env.APP_DB.prepare(
		`UPDATE grants SET deleted_at = NULL
		 WHERE org_id = ? AND subject_type = 'user' AND subject_id = ?`,
	)
		.bind(orgId, userId)
		.run()
	expect(
		await resumeEnablement({ db: env.APP_DB, orgId, id: enablementId }),
	).toBe(true)
	expect(
		await statusOf('stripe-sync-rotate', await stripeSigned(previousSecret)),
	).toBe(200)
	expect(
		await statusOf('stripe-sync-rotate', await stripeSigned(currentSecret)),
	).toBe(200)
	const afterSuccess = await env.APP_DB.prepare(
		`SELECT previous_hmac_secret_encrypted FROM webhook_endpoints WHERE id = ?`,
	)
		.bind(endpointId)
		.first<{ previous_hmac_secret_encrypted: string | null }>()
	expect(afterSuccess?.previous_hmac_secret_encrypted).toBeNull()
})

test('an accepted ack delivery is visible before any consumer runs, and a failed enqueue finishes that row', async () => {
	const userId = await setupOwnerWithWebhooks(['planning'])
	declareWebhook({ name: 'planning' })
	const body = JSON.stringify({ action: 'opened' })

	expect(await statusOf('planning', { body, unsigned: true })).toBe(202)
	const { deliveryId } = enqueued(0)
	const [accepted] = await listDeliveries(userId, 'planning')
	expect(accepted).toMatchObject({
		id: deliveryId,
		status: 'running',
		metadata: expect.objectContaining({
			state: 'accepted',
			httpStatus: 202,
			payloadBytes: body.length,
		}),
	})

	mocks.enqueueWebhookDispatch.mockRejectedValueOnce(
		new Error('queue unavailable'),
	)
	consoleError.mockImplementation(() => {})
	expect(await statusOf('planning', { body, unsigned: true })).toBe(503)
	const unavailableId = enqueued(1).deliveryId
	const rows = await listDeliveries(userId, 'planning')
	expect(rows).toHaveLength(2)
	expect(rows.find((run) => run.id === unavailableId)).toMatchObject({
		status: 'error',
		errorMessage: 'dispatch_unavailable',
		metadata: expect.objectContaining({ state: 'failed', httpStatus: 503 }),
	})
})

test('a webhook with no enablement on answers 409 instead of running', async () => {
	const userId = await setupOwnerWithWebhooks(['plain'])
	declareWebhook({ name: 'plain' })
	const body = JSON.stringify({ event: 'ping' })

	await env.APP_DB.prepare(`DELETE FROM enablements`).run()
	const off = await sendWebhook('plain', { body, unsigned: true })
	expect(off.status).toBe(409)
	const offBody = (await off.json()) as {
		error: { code: string; message: string; details: { approvalUrl: string } }
	}
	expect(offBody.error.code).toBe('enablement_not_on')
	expect(offBody.error.details.approvalUrl).toMatch(
		/^https?:\/\/[^/]+\/@alice\/sentry-bridge\/approve-credentials\?enable=webhook%3Aplain%3Amint-plain$/,
	)
	expect(offBody.error.message).toBe(
		`Webhook "plain" is not approved, so nothing ran. Minting a URL does not turn a webhook on. Approve it: ${offBody.error.details.approvalUrl}`,
	)

	// Nobody has turned it on: ack mode answers 409 instead of queueing.
	expect(await statusOf('plain', { body, unsigned: true })).toBe(409)
	expect(mocks.enqueueWebhookDispatch).not.toHaveBeenCalled()
	const rejected = (await listDeliveries(userId, 'plain')).filter(
		(run) => run.status === 'error',
	)
	expect(rejected.map((run) => run.errorMessage)).toEqual([
		'enablement_not_on',
		'enablement_not_on',
	])
})

test('form-sorted HMAC verifies the ingress URL and decoded fields, and dedupes by delivery ID alone', async () => {
	const name = 'form-signed'
	const userId = await setupOwnerWithWebhooks([name])
	await useMappedSecret(name, userId, 'formSigningKey')
	const secret = 'made-up-form-signing-secret'
	mockSecretValue(secret)
	declareWebhook({
		name,
		responseMode: 'sync',
		verification: {
			type: 'hmac-sha1',
			header: 'x-form-signature',
			secretName: 'formSigningKey',
			encoding: 'base64',
			signedPayload: 'url.form-sorted',
		},
		replay: { deliveryIdHeader: 'x-delivery-id' },
	})
	const origin = 'https://public.example:8443'
	const query = 'z=%2f&x=a+b&x=a%20b'
	const url = `${origin}/@alice/webhooks/sentry-bridge/${name}/${urlSecret}?${query}`
	const signature = (payload: string) =>
		computeWebhookHmacSignature({
			algorithm: 'hmac-sha1',
			secret,
			body: encodeBody(payload),
			encoding: 'base64',
		})
	const body = 'b=first+value&Z=%2B&%62=second%26value&a=caf%C3%A9'
	const headers = {
		'content-type': 'Application/X-WWW-Form-Urlencoded; charset=UTF-8',
		'x-form-signature': await signature(
			`${url}Z+acafébfirst valuebsecond&value`,
		),
		'x-delivery-id': 'delivery-one',
		forwarded: 'proto=http;host=internal.example:8080',
		'x-forwarded-proto': 'http',
		'x-forwarded-host': 'internal.example',
		'x-forwarded-port': '8080',
	}
	const original = { origin, query, body, headers }
	const exportMock = createHashedIdempotencyExportMock()
	expect(await statusOf(name, original)).toBe(200)
	expect(await statusOf(name, original)).toBe(200)
	expect(exportMock.exportInvocations).toBe(1)
	expect(invoked(0).idempotencyKey).toBe(invoked(1).idempotencyKey)
	for (const tampered of [
		{ origin: 'http://public.example:8443' },
		{ origin: 'https://other.example:8443' },
		{ origin: 'https://public.example:8444' },
		{ query: 'z=%2F&x=a+b&x=a%20b' },
		{ body: body.replace('&Z=', '&Y=') },
		{ body: body.replace('first', 'altered') },
		{ body: 'b=second%26value&Z=%2B&b=first+value&a=caf%C3%A9' },
	]) {
		expect(await statusOf(name, { ...original, ...tampered })).toBe(401)
	}
	expect(
		await statusOf(name, {
			...original,
			headers: { ...headers, 'content-type': 'application/json' },
			body: '{}',
		}),
	).toBe(401)
	expect(
		(await listDeliveries(userId, name)).map((run) => run.errorMessage),
	).toContain('unsupported_content_type')
	expect(
		await statusOf(name, {
			...original,
			headers: {
				...headers,
				'x-form-signature': await signature(url),
				'x-delivery-id': 'delivery-empty',
			},
			body: '',
		}),
	).toBe(200)
	expect(exportMock.exportInvocations).toBe(2)
})

test('form-sorted HMAC can sign sorted unique values instead of received values', async () => {
	const name = 'form-signed'
	const userId = await setupOwnerWithWebhooks([name])
	await useMappedSecret(name, userId, 'formSigningKey')
	const secret = 'made-up-form-signing-secret'
	mockSecretValue(secret)
	declareWebhook({
		name,
		responseMode: 'sync',
		verification: {
			type: 'hmac-sha1',
			header: 'x-form-signature',
			secretName: 'formSigningKey',
			encoding: 'base64',
			signedPayload: 'url.form-sorted',
			formFields: 'dedupe',
		},
	})
	const origin = 'https://public.example'
	const url = `${origin}/@alice/webhooks/sentry-bridge/${name}/${urlSecret}`
	const send = async (body: string, suffix: string) =>
		statusOf(name, {
			origin,
			body,
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				'x-form-signature': await computeWebhookHmacSignature({
					algorithm: 'hmac-sha1',
					secret,
					body: encodeBody(url + suffix),
					encoding: 'base64',
				}),
			},
		})
	expect(await send('b=z&a=1&b=a&%62=%7A', 'a1bzbabz')).toBe(401)
	expect(await send('b=z&a=1&b=a&%62=%7A', 'a1babz')).toBe(200)
	expect(await send('b=a&b=z&a=1', 'a1babz')).toBe(200)
	expect(await send('', '')).toBe(200)
})

test('Standard Webhooks admits a signed delivery and deduplicates by its authenticated ID', async () => {
	const userId = await setupOwnerWithWebhooks(['standard'])
	await useMappedSecret('standard', userId, 'incomingWebhookKey')
	const rawKey = new Uint8Array(32).fill(191)
	mockSecretValue(`whsec_${btoa(String.fromCharCode(...rawKey))}`)
	declareWebhook({
		name: 'standard',
		responseMode: 'sync',
		verification: {
			type: 'hmac-sha256',
			header: 'webhook-signature',
			secretName: 'incomingWebhookKey',
			encoding: 'base64',
			profile: 'standard-webhooks',
		},
		replay: {
			deliveryIdHeader: 'webhook-id',
			timestampHeader: 'webhook-timestamp',
			timestampFormat: 'unix-seconds',
		},
	})
	const body = '{ "event": "received" }'
	const deliveryId = 'msg_sample'
	const nowSeconds = Math.floor(Date.now() / 1000)
	const headers = async (timestamp: number) => ({
		'webhook-id': deliveryId,
		'webhook-timestamp': String(timestamp),
		'webhook-signature': await computeWebhookHmacSignature({
			algorithm: 'hmac-sha256',
			secret: rawKey,
			body: encodeBody(`${deliveryId}.${timestamp}.${body}`),
			encoding: 'base64',
			prefix: 'v1,',
		}),
	})
	const current = await headers(nowSeconds)
	const exportMock = createHashedIdempotencyExportMock()
	expect(await statusOf('standard', { body, headers: current })).toBe(200)
	expect(
		await statusOf('standard', {
			body,
			headers: { ...current, 'idempotency-key': 'caller-override' },
		}),
	).toBe(200)
	expect(exportMock.exportInvocations).toBe(1)
	expect(invoked(0).idempotencyKey).toBe(invoked(1).idempotencyKey)
	expect(
		await statusOf('standard', {
			body,
			headers: { ...current, 'webhook-id': 'msg_other' },
		}),
	).toBe(401)
	expect(
		await statusOf('standard', {
			body,
			headers: await headers(nowSeconds - 301),
		}),
	).toBe(401)
	expect(mocks.invokePackageExport).toHaveBeenCalledTimes(2)
})

test('opt-in webhook replay protection rejects stale timestamps and dedupes delivery ids', async () => {
	const userId = await setupOwnerWithWebhooks(['stripe', 'github', 'unix'])
	await useMappedSecret('stripe', userId, 'stripeWebhookSecret')
	await useMappedSecret('github', userId)
	mockSecretValue(hmacSecret)

	const body = JSON.stringify({ event: 'invoice.paid' })
	const nowSeconds = Math.floor(Date.now() / 1000)
	const stripeHeader = async (seconds: number) => {
		const payload = buildWebhookTimestampBodyPayload({
			timestampToken: String(seconds),
			body: encodeBody(body),
		})
		return {
			'stripe-signature': `t=${seconds},v1=${await sign(payload, null)}`,
		}
	}

	declareWebhook({
		name: 'stripe',
		verification: {
			type: 'hmac-sha256',
			header: 'stripe-signature',
			secretName: 'stripeWebhookSecret',
			encoding: 'hex',
			signedPayload: 'timestamp.body',
		},
		replay: {
			timestampHeader: 'Stripe-Signature',
			timestampFormat: 'stripe-signature',
			toleranceSeconds: 300,
		},
	})

	const acceptedStripe = await sendWebhook('stripe', {
		body,
		headers: await stripeHeader(nowSeconds),
	})
	expect(acceptedStripe.status).toBe(202)
	expect(await acceptedStripe.json()).toEqual({ ok: true })

	const staleStripe = await sendWebhook('stripe', {
		body,
		headers: await stripeHeader(nowSeconds - 1000),
	})
	expect(staleStripe.status).toBe(401)
	expect(await staleStripe.json()).toEqual({
		ok: false,
		error: {
			code: 'invalid_signature',
			message: 'Webhook signature verification failed.',
		},
	})
	expect(await statusOf('stripe', { body })).toBe(401)
	const bodyOnlySignature = await sign(body, null)
	expect(
		await statusOf('stripe', {
			body,
			headers: {
				'stripe-signature': `t=${nowSeconds},v1=${bodyOnlySignature}`,
			},
		}),
	).toBe(401)

	for (const [timestampFormat, timestamp, status] of [
		['unix-seconds', String(nowSeconds), 202],
		['unix-seconds', String(nowSeconds * 1000), 401],
		['unix-millis', String(Date.now()), 202],
		['iso-8601', new Date().toISOString(), 202],
	] as const) {
		declareWebhook({
			name: 'unix',
			replay: { timestampHeader: 'X-Timestamp', timestampFormat },
		})
		expect(
			await statusOf('unix', { body, headers: { 'x-timestamp': timestamp } }),
		).toBe(status)
	}

	declareWebhook({
		name: 'github',
		responseMode: 'sync',
		verification: githubVerification,
		replay: { deliveryIdHeader: 'X-GitHub-Delivery' },
	})
	const githubBody = JSON.stringify({ ref: 'refs/heads/main' })
	const githubHeaders = {
		'x-hub-signature-256': await sign(githubBody),
		'x-github-delivery': 'delivery-abc',
	}
	const exportMock = createHashedIdempotencyExportMock()

	const firstGithub = await sendWebhook('github', {
		body: githubBody,
		headers: githubHeaders,
	})
	const firstGithubBody = await firstGithub.json()
	expect(firstGithub.status).toBe(200)
	expect(firstGithubBody).toEqual({ ok: true, result: { handled: true } })

	await new Promise((resolve) => setTimeout(resolve, 10))

	const replayedGithub = await sendWebhook('github', {
		body: githubBody,
		headers: githubHeaders,
	})
	expect(replayedGithub.status).toBe(200)
	expect(await replayedGithub.json()).toEqual(firstGithubBody)
	expect(exportMock.exportInvocations).toBe(1)
	expect(mocks.invokePackageExport).toHaveBeenCalledTimes(2)
	const [firstCall, secondCall] = [invoked(0), invoked(1)]
	expect(firstCall.idempotencyKey).toBe(secondCall.idempotencyKey)
	expect(firstCall.idempotencyKey).toBe(
		`${firstCall.idempotencyKey.slice(0, 64)}:enablement:${await enablementIdOf('github')}`,
	)
	expect(firstCall.idempotencyKey.slice(0, 64)).toMatch(/^[0-9a-f]{64}$/)
	expect(firstCall.idempotencyParamsHash).toBe('ignore')
	expect(secondCall.idempotencyParamsHash).toBe('ignore')
	expect(firstCall.params.webhook.receivedAt).not.toBe(
		secondCall.params.webhook.receivedAt,
	)

	const otherGithubBody = JSON.stringify({ ref: 'refs/heads/other' })
	const differentBodyReplay = await sendWebhook('github', {
		body: otherGithubBody,
		headers: {
			'x-hub-signature-256': await sign(otherGithubBody),
			'x-github-delivery': 'delivery-abc',
		},
	})
	expect(differentBodyReplay.status).toBe(200)
	expect(await differentBodyReplay.json()).toEqual(firstGithubBody)
	expect(exportMock.exportInvocations).toBe(1)

	expect(
		await statusOf('github', {
			body: githubBody,
			headers: { 'x-hub-signature-256': githubHeaders['x-hub-signature-256'] },
		}),
	).toBe(401)
	expect(exportMock.exportInvocations).toBe(1)
})

test('first-party trusted webhooks accept Idempotency-Key, params mode, and a higher rate limit', async () => {
	const userId = await setupOwnerWithWebhooks([
		'message-created',
		'burst',
		'vendor',
	])
	declareWebhook({
		name: 'message-created',
		responseMode: 'sync',
		inputMode: 'params',
	})
	const exportMock = createHashedIdempotencyExportMock()
	const postMessage = (body: unknown, headers?: Record<string, string>) =>
		sendWebhook('message-created', { body: JSON.stringify(body), headers })

	const envelope = {
		params: { messageId: 'm-1', content: 'hello' },
		idempotencyKey: 'evt-discord-1',
	}
	const first = await postMessage(envelope)
	expect(first.status).toBe(200)
	expect(await first.json()).toEqual({ ok: true, result: { handled: true } })
	expect(exportMock.exportInvocations).toBe(1)
	expect(invoked(0).params).toEqual({ messageId: 'm-1', content: 'hello' })
	const enablementSuffix = `:enablement:${await enablementIdOf('message-created')}`
	expect(invoked(0).idempotencyKey).toBe(`evt-discord-1${enablementSuffix}`)
	expect(invoked(0).idempotencyParamsHash).toBeUndefined()
	expect(invoked(0).idempotencyHashParams).toBeUndefined()

	const replay = await postMessage(envelope, {
		'Idempotency-Key': 'evt-discord-1',
	})
	expect(replay.status).toBe(200)
	expect(await replay.json()).toMatchObject({
		ok: true,
		result: { handled: true },
		idempotency: { replayed: true },
	})
	expect(exportMock.exportInvocations).toBe(1)

	const mismatch = await postMessage({
		params: { messageId: 'm-1', content: 'different' },
		idempotencyKey: 'evt-discord-1',
	})
	expect(mismatch.status).toBe(409)
	expect(await mismatch.json()).toMatchObject({
		ok: false,
		error: { code: 'idempotency_mismatch' },
	})
	expect(exportMock.exportInvocations).toBe(1)

	mocks.invokePackageExport.mockImplementationOnce(async () => ({
		status: 409,
		body: { ok: false, error: { code: 'invocation_in_progress' } },
	}))
	const inProgress = await postMessage({
		params: { messageId: 'm-9' },
		idempotencyKey: 'evt-in-progress',
	})
	expect(inProgress.status).toBe(409)
	expect(await inProgress.json()).toMatchObject({
		ok: false,
		error: { code: 'invocation_in_progress' },
	})

	const routedBody = {
		route: 'linkedin/register-video-upload',
		dryRun: false,
		params: { fileSizeBytes: 12, confirm: true },
	}
	for (const [directBody, key] of [
		[{ videoId: 'v-1' }, 'evt-direct-1'],
		[routedBody, 'evt-routed-1'],
	] as const) {
		expect(
			(await postMessage(directBody, { 'Idempotency-Key': key })).status,
		).toBe(200)
		expect(invoked(-1).params).toEqual(directBody)
		expect(invoked(-1).idempotencyKey).toBe(`${key}${enablementSuffix}`)
	}

	const invalidParams = await postMessage(['not', 'an', 'object'])
	expect(invalidParams.status).toBe(400)
	expect(await invalidParams.json()).toMatchObject({
		ok: false,
		error: { code: 'invalid_params' },
	})

	declareWebhook({
		name: 'burst',
		inputMode: 'params',
		rateLimitPerMinute: 2,
	})
	const burstStatuses = []
	for (const n of [1, 2, 3]) {
		burstStatuses.push(
			await statusOf('burst', {
				body: JSON.stringify({ n }),
				headers: { 'Idempotency-Key': `burst-${n}` },
			}),
		)
	}
	expect(burstStatuses).toEqual([202, 202, 429])
	expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(2)
	expect(enqueued(0).callerIdempotency).toBe(true)

	await mintWebhook({ userId, webhookName: 'retired' })
	const retiredKey = `webhook:user:${userId}:endpoint:mint-retired`
	await checkRateLimit(env.APP_DB, retiredKey, webhookRateLimitConfig)
	const now = Math.floor(Date.now() / 1000)
	await env.APP_DB.batch(
		Array.from({ length: webhookRateLimitConfig.maxRequests - 1 }, () =>
			env.APP_DB.prepare(
				`INSERT INTO _rate_limits (key, ts) VALUES (?, ?)`,
			).bind(retiredKey, now),
		),
	)
	expect(await statusOf('retired', { body: JSON.stringify({ n: 1 }) })).toBe(
		429,
	)
	expect(await listDeliveries(userId, 'retired')).toEqual([])

	await useMappedSecret('vendor', userId)
	declareWebhook({
		name: 'vendor',
		responseMode: 'sync',
		verification: githubVerification,
	})
	mockSecretValue(hmacSecret)
	const vendorBody = JSON.stringify({ ref: 'refs/heads/main' })
	expect(
		await statusOf('vendor', {
			body: vendorBody,
			headers: { 'x-hub-signature-256': await sign(vendorBody) },
		}),
	).toBe(200)
	expect(invoked(-1).params.webhook.name).toBe('vendor')
	expect(invoked(-1).params.request.json).toEqual({ ref: 'refs/heads/main' })
})

test('rotate overlap accepts the previous URL until the new URL is used or the grace expires', async () => {
	const userId = await setupOwnerWithWebhooks([])
	const previousSecret = 'previous-url-secret'
	const currentSecret = 'current-url-secret'
	await mintWebhook({
		userId,
		webhookName: 'overlap',
		urlSecret: currentSecret,
		previousUrlSecret: previousSecret,
		previousExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
	})
	const readOverlap = () =>
		env.APP_DB.prepare(
			`SELECT previous_url_secret_hash, previous_url_secret_expires_at
			FROM webhook_endpoints WHERE id = 'mint-overlap'`,
		).first<{
			previous_url_secret_hash: string | null
			previous_url_secret_expires_at: string | null
		}>()

	declareWebhook({ name: 'overlap' })
	expect(await statusOf('overlap', { urlSecret: previousSecret })).toBe(202)
	expect((await readOverlap())?.previous_url_secret_hash).toBeTruthy()

	await useMappedSecret('overlap', userId)
	declareWebhook({ name: 'overlap', verification: githubVerification })
	mockSecretValue(hmacSecret)
	expect(await statusOf('overlap', { urlSecret: currentSecret })).toBe(401)
	expect((await readOverlap())?.previous_url_secret_hash).toBeTruthy()

	const confirmBody = JSON.stringify({ event: 'push' })
	expect(
		await statusOf('overlap', {
			urlSecret: currentSecret,
			body: confirmBody,
			headers: { 'x-hub-signature-256': await sign(confirmBody) },
		}),
	).toBe(202)
	expect(await readOverlap()).toEqual({
		previous_url_secret_hash: null,
		previous_url_secret_expires_at: null,
	})
	expect(await statusOf('overlap', { urlSecret: previousSecret })).toBe(404)

	await env.APP_DB.prepare(`DELETE FROM webhook_endpoints`).run()
	await mintWebhook({
		userId,
		webhookName: 'expired',
		urlSecret: currentSecret,
		previousUrlSecret: previousSecret,
		previousExpiresAt: '2026-07-23T00:00:00.000Z',
	})
	declareWebhook({ name: 'expired' })
	expect(await statusOf('expired', { urlSecret: previousSecret })).toBe(404)
	expect(await statusOf('expired', { urlSecret: currentSecret })).toBe(202)
})

test('sync rotate overlap survives a rejected or failed new-URL delivery', async () => {
	const userId = await setupOwnerWithWebhooks([])
	const previousSecret = 'previous-url-secret'
	const currentSecret = 'current-url-secret'
	await mintWebhook({
		userId,
		webhookName: 'sync-overlap',
		urlSecret: currentSecret,
		previousUrlSecret: previousSecret,
		previousExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
	})
	const readPreviousHash = async () =>
		(
			await env.APP_DB.prepare(
				`SELECT previous_url_secret_hash FROM webhook_endpoints
				WHERE id = 'mint-sync-overlap'`,
			).first<{ previous_url_secret_hash: string | null }>()
		)?.previous_url_secret_hash
	declareWebhook({ name: 'sync-overlap', responseMode: 'sync' })
	const body = JSON.stringify({ event: 'push' })

	mocks.invokePackageExport.mockImplementationOnce(async () => ({
		status: 409,
		body: {
			ok: false,
			error: { code: 'enablement_not_on', message: 'not approved' },
		},
	}))
	expect(
		await statusOf('sync-overlap', {
			urlSecret: currentSecret,
			body,
			unsigned: true,
		}),
	).toBe(409)
	expect(await readPreviousHash()).toBeTruthy()

	mocks.invokePackageExport.mockImplementationOnce(async () => ({
		status: 500,
		body: { ok: false, error: { code: 'boom' } },
	}))
	expect(
		await statusOf('sync-overlap', {
			urlSecret: currentSecret,
			body,
			unsigned: true,
		}),
	).toBe(502)
	expect(await readPreviousHash()).toBeTruthy()

	expect(
		await statusOf('sync-overlap', {
			urlSecret: previousSecret,
			body,
			unsigned: true,
		}),
	).toBe(200)
	expect(await readPreviousHash()).toBeTruthy()

	expect(
		await statusOf('sync-overlap', {
			urlSecret: currentSecret,
			body,
			unsigned: true,
		}),
	).toBe(200)
	expect(await readPreviousHash()).toBeNull()
	expect(
		await statusOf('sync-overlap', {
			urlSecret: previousSecret,
			body,
			unsigned: true,
		}),
	).toBe(404)
})

test('challenge proof uses the mapped Key and rejects missing or explicit None mappings', async () => {
	const userId = await setupOwnerWithWebhooks(['proof'])
	declareWebhook({
		name: 'proof',
		challenge: {
			type: 'subscription-challenge',
			method: 'GET',
			challenge: { in: 'query', key: 'challenge' },
			prove: {
				kind: 'verify-token',
				in: 'query',
				key: 'proof',
				secretName: 'proof-key',
			},
			respond: { as: 'text' },
		},
	})
	mocks.resolveSecret.mockImplementation(
		async (input: { credentialId?: string }) =>
			secretLookup(input.credentialId === 'mapped-proof' ? 'mapped' : 'legacy'),
	)
	const send = (proof: string) =>
		sendWebhook('proof', {
			method: 'GET',
			query: `challenge=hello&proof=${proof}`,
		})
	const unmapped = await send('legacy')
	expect(unmapped.status).toBe(401)
	expect(await unmapped.text()).toContain(
		'verification_secret_unmapped:proof-key',
	)
	expect(mocks.resolveSecret).not.toHaveBeenCalled()
	await setWebhookNeedMapping(userId, 'proof-key', ['mapped-proof'])
	expect((await send('mapped')).status).toBe(200)
	expect((await send('legacy')).status).toBe(401)
	await setWebhookNeedMapping(userId, 'proof-key', [])
	const denied = await send('legacy')
	expect(denied.status).toBe(401)
	expect(await denied.text()).toContain(
		'verification_secret_unmapped:proof-key',
	)
})

test('subscription challenges answer on minted URLs without invoking exports', async () => {
	const userId = await setupOwnerWithWebhooks(['activity-event'])
	const hook = 'activity-event'
	const getChallenge = (query: string) =>
		sendWebhook(hook, { method: 'GET', query })
	const crcQuery = 'crc_token=x-crc-token'
	const crcChallenge = {
		type: 'subscription-challenge',
		method: 'GET',
		challenge: { in: 'query', key: 'crc_token' },
		prove: {
			kind: 'hmac',
			secretName: 'xConsumerSecret',
			algorithm: 'hmac-sha256',
			encoding: 'base64',
			prefix: 'sha256=',
		},
		respond: { as: 'json-hmac', key: 'response_token' },
	} as const

	declareWebhook({ name: hook, challenge: crcChallenge })
	await setWebhookNeedMapping(userId, 'xConsumerSecret')
	mockSecretValue('consumer-secret')
	const crcResponse = await getChallenge(crcQuery)
	expect(crcResponse.status).toBe(200)
	const crcJson = (await crcResponse.json()) as { response_token: string }
	expect(crcJson.response_token).toMatch(/^sha256=/)
	expect(await listDeliveries(userId, hook)).toEqual([])
	mockSecretValue(null)
	expect((await getChallenge(crcQuery)).status).toBe(401)

	declareWebhook({
		name: hook,
		challenge: {
			type: 'subscription-challenge',
			method: 'POST',
			challenge: { in: 'json', key: 'challenge' },
			when: { json: { type: 'url_verification' } },
			prove: {
				kind: 'request-hmac',
				secretName: 'slackSigningSecret',
				algorithm: 'hmac-sha256',
				encoding: 'hex',
				prefix: 'v0=',
				timestampHeader: 'x-slack-request-timestamp',
				signatureHeader: 'x-slack-signature',
				signedPayload: 'v0.timestamp.body',
			},
			respond: { as: 'json', key: 'challenge' },
		},
	})
	const slackBody = JSON.stringify({
		type: 'url_verification',
		challenge: 'slack-challenge',
	})
	mockSecretValue('slack-signing-secret')
	const timestamp = String(Math.floor(Date.now() / 1000))
	const sendSlack = async () =>
		sendWebhook(hook, {
			body: slackBody,
			headers: {
				'x-slack-request-timestamp': timestamp,
				'x-slack-signature': await sign(
					`v0:${timestamp}:${slackBody}`,
					'v0=',
					'slack-signing-secret',
				),
			},
		})
	const slackUnmapped = await sendSlack()
	expect(slackUnmapped.status).toBe(401)
	expect(await slackUnmapped.text()).toContain(
		'verification_secret_unmapped:slackSigningSecret',
	)
	await setWebhookNeedMapping(userId, 'slackSigningSecret')
	const slackOk = await sendSlack()
	expect(slackOk.status).toBe(200)
	expect(await slackOk.json()).toEqual({ challenge: 'slack-challenge' })
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()

	declareWebhook({ name: hook })
	const noChallengeGet = await getChallenge('crc_token=x')
	expect(noChallengeGet.status).toBe(405)
	expect(noChallengeGet.headers.get('Allow')).toBe('POST')

	await suspendOwner(userId, '2026-07-24T12:00:00.000Z')
	declareWebhook({ name: hook, challenge: crcChallenge })
	mockSecretValue('consumer-secret')
	expect((await getChallenge(crcQuery)).status).toBe(403)
	expect(await listDeliveries(userId, hook)).toEqual([])
})

test('a GitHub ping to the URL webhookUrlApply registered for a team-org package reaches ingress and records a delivery', async () => {
	const personId = await setupOwnerWithWebhooks([])
	const teamOrgId = 'org-kody-team'
	const now = '2026-11-07T00:00:00.000Z'
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			VALUES (?, 'kody', 'Kody', ?, ?)`,
		).bind(teamOrgId, now, now),
		env.APP_DB.prepare(
			`INSERT INTO handles (handle, user_id, org_id, created_at)
			VALUES ('kody', NULL, ?, ?)`,
		).bind(teamOrgId, now),
		env.APP_DB.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES (?, ?, 'owner', ?)`,
		).bind(teamOrgId, personId, now),
		env.APP_DB.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, tags_json, source_id,
				has_app, hidden, is_private, created_at, updated_at
			) VALUES (
				'pkg-team', ?, '@kody/kody-factory', 'kody-factory', 'Factory',
				'[]', 'src-team', 0, 0, 1, ?, ?
			)`,
		).bind(teamOrgId, now, now),
	])
	await seedWebhookPackageSource({
		sourceId: 'src-team',
		packageId: 'pkg-team',
		userId: teamOrgId,
		name: '@kody/kody-factory',
		kodyId: 'kody-factory',
	})
	await clearRunRecords({ env, userId: ownerIdFromStored(teamOrgId) })
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@kody/kody-factory',
			exports: { './on-github': './src/on-github.ts' },
			kody: {
				id: 'kody-factory',
				description: 'Factory',
				webhooks: [
					{
						name: 'github',
						export: './on-github',
						responseMode: 'sync',
						verification: {
							type: 'hmac-sha256',
							header: 'x-hub-signature-256',
							encoding: 'hex',
							prefix: 'sha256=',
						},
					},
				],
			},
		},
	})
	const binding = await loadOrgBindingForSlug(env.APP_DB, personId, 'kody')
	if (!binding) throw new Error('expected team org membership')
	const request = deriveRequestContext({
		user: { userId: personIdFromStored(personId), username: 'alice' },
		source: { kind: 'session' },
		orgBinding: binding,
	})
	const ownerId = ownerIdFromStored(teamOrgId)
	const minted = await mintWebhookUrlForUser({
		env,
		request,
		userId: ownerId,
		email: 'alice@example.com',
		username: 'alice',
		kodyId: 'kody-factory',
		webhookName: 'github',
		requestUrl: 'https://test.kody.dev',
	})
	await insertEnablement({
		db: env.APP_DB,
		enablement: {
			orgId: ownerId,
			packageId: 'pkg-team',
			triggerKind: 'webhook',
			triggerName: 'github',
			instanceId: minted.endpointId,
			enablerUserId: personId,
			origin: 'enabled',
		},
	})

	const registration = vi.fn(
		async (_url: string, _init?: RequestInit) =>
			new Response(JSON.stringify({ id: 4242 }), { status: 201 }),
	)
	vi.stubGlobal('fetch', registration)
	try {
		await expect(
			applyWebhookUrlForUser({
				env,
				request,
				userId: ownerId,
				email: 'alice@example.com',
				username: 'alice',
				handle: minted.handle,
				requestUrl: 'https://test.kody.dev',
				destination: {
					type: 'http',
					url: 'https://api.github.com/repos/acme/api/hooks',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						name: 'web',
						events: ['issues', 'issue_comment'],
						config: {
							url: '{{webhookUrl}}',
							secret: '{{webhookSecret}}',
							content_type: 'json',
						},
					}),
				},
			}),
		).resolves.toMatchObject({ ok: true, remoteId: '4242' })
	} finally {
		vi.unstubAllGlobals()
	}
	const registered = JSON.parse(String(registration.mock.calls[0]![1]!.body))
		.config as { url: string; secret: string }
	const hookUrl = new URL(registered.url)
	expect(hookUrl.pathname).toMatch(/^\/@kody\/webhooks\/kody-factory\/github\//)

	// GitHub's automatic ping right after the hook is created.
	const ping = JSON.stringify({
		zen: 'Keep it logically awesome.',
		hook_id: 4242,
	})
	const deliver = async (url: string) => {
		const ctx = createExecutionContext()
		const response = await handleWebhookIngressRequest(
			new Request(url, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-github-event': 'ping',
					'x-hub-signature-256': await sign(ping, 'sha256=', registered.secret),
				},
				body: ping,
			}),
			env,
			ctx,
		)
		await waitOnExecutionContext(ctx)
		return response
	}
	// The pre-fix URL named the acting person and missed the package.
	expect(
		(await deliver(registered.url.replace('/@kody/', '/@alice/'))).status,
	).toBe(404)
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()

	const response = await deliver(registered.url)
	expect(response.status).toBe(200)
	expect(mocks.invokePackageExport).toHaveBeenCalledTimes(1)
	expect(invoked(-1).params.request.json).toEqual(JSON.parse(ping))
	expect((await listDeliveries(teamOrgId, 'github'))[0]).toMatchObject({
		status: 'success',
	})
})

test('oidc-jwt verification checks the bearer JWT before the export runs and never falls back to the URL secret', async () => {
	const userId = await setupOwnerWithWebhooks(['pubsub-push'])
	const issuer = 'https://idp.acme.dev'
	const audience = 'https://hooks.acme.dev/pubsub-push'
	const jwksUrl = 'https://idp.acme.dev/ingress-test/jwks.json'
	declareWebhook({
		name: 'pubsub-push',
		verification: {
			type: 'oidc-jwt',
			issuer,
			jwksUrl,
			audience,
			email: 'push-sender@acme.dev',
		},
	})

	const generate = async () =>
		(await crypto.subtle.generateKey(
			{
				name: 'RSASSA-PKCS1-v1_5',
				modulusLength: 2048,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: 'SHA-256',
			},
			true,
			['sign', 'verify'],
		)) as CryptoKeyPair
	const signer = await generate()
	const forger = await generate()
	const publicJwk = await crypto.subtle.exportKey('jwk', signer.publicKey)
	const base64Url = (input: string | ArrayBuffer) => {
		const bytes =
			typeof input === 'string'
				? new TextEncoder().encode(input)
				: new Uint8Array(input)
		let binary = ''
		for (const byte of bytes) binary += String.fromCharCode(byte)
		return btoa(binary)
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '')
	}
	const nowSeconds = Math.floor(Date.now() / 1000)
	const mint = async (
		claims: Record<string, unknown> = {},
		{
			key = signer.privateKey,
			header = {},
		}: { key?: CryptoKey; header?: Record<string, unknown> } = {},
	) => {
		const signingInput = `${base64Url(JSON.stringify({ alg: 'RS256', kid: 'acme-1', typ: 'JWT', ...header }))}.${base64Url(
			JSON.stringify({
				iss: issuer,
				aud: audience,
				iat: nowSeconds,
				exp: nowSeconds + 3600,
				email: 'push-sender@acme.dev',
				email_verified: true,
				...claims,
			}),
		)}`
		const signature = await crypto.subtle.sign(
			'RSASSA-PKCS1-v1_5',
			key,
			new TextEncoder().encode(signingInput),
		)
		return `${signingInput}.${base64Url(signature)}`
	}
	const jwksFetch = vi.fn(
		async () =>
			new Response(
				JSON.stringify({
					keys: [{ ...publicJwk, kid: 'acme-1', alg: 'RS256', use: 'sig' }],
				}),
				{ headers: { 'cache-control': 'public, max-age=3600' } },
			),
	)
	const originalFetch = globalThis.fetch
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
		String(input instanceof Request ? input.url : input) === jwksUrl
			? jwksFetch()
			: originalFetch(input, init),
	)
	try {
		const body = JSON.stringify({ message: { data: 'e30=' } })
		const deliver = async (authorization?: string) =>
			await statusOf('pubsub-push', {
				body,
				unsigned: true,
				headers: authorization ? { authorization } : {},
			})

		expect(await deliver(`Bearer ${await mint()}`)).toBe(202)
		expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(1)
		expect(enqueued(0).params.request.body).toBe(body)
		expect(enqueued(0).params.request.headers).not.toHaveProperty(
			'authorization',
		)

		const signature = (await mint()).split('.')[2]!
		const rejected: Array<[string, string | undefined]> = [
			['oidc_missing_token', undefined],
			['oidc_missing_token', 'Basic dXNlcjpwYXNz'],
			['oidc_malformed_token', 'Bearer not.a.jwt'],
			[
				'oidc_invalid_signature',
				`Bearer ${await mint({}, { key: forger.privateKey })}`,
			],
			['oidc_expired', `Bearer ${await mint({ exp: nowSeconds - 600 })}`],
			['oidc_not_yet_valid', `Bearer ${await mint({ nbf: nowSeconds + 600 })}`],
			[
				'oidc_wrong_audience',
				`Bearer ${await mint({ aud: 'https://hooks.acme.dev/other' })}`,
			],
			[
				'oidc_wrong_issuer',
				`Bearer ${await mint({ iss: 'https://evil.acme.dev' })}`,
			],
			[
				'oidc_email_mismatch',
				`Bearer ${await mint({ email: 'someone@acme.dev' })}`,
			],
			[
				'oidc_email_unverified',
				`Bearer ${await mint({ email_verified: false })}`,
			],
			[
				'oidc_unsupported_alg',
				`Bearer ${base64Url(JSON.stringify({ alg: 'HS256', kid: 'acme-1' }))}.${base64Url(JSON.stringify({ iss: issuer, aud: audience, exp: nowSeconds + 60 }))}.${signature}`,
			],
			[
				'oidc_unsupported_alg',
				`Bearer ${base64Url(JSON.stringify({ alg: 'none', kid: 'acme-1' }))}.${base64Url(JSON.stringify({ iss: issuer, aud: audience, exp: nowSeconds + 60 }))}.${signature}`,
			],
		]
		for (const [, authorization] of rejected) {
			expect(await deliver(authorization)).toBe(401)
		}
		expect(mocks.enqueueWebhookDispatch).toHaveBeenCalledTimes(1)
		expect(mocks.invokePackageExport).not.toHaveBeenCalled()
		expect(
			(await listDeliveries(userId, 'pubsub-push'))
				.filter((run) => run.status === 'error')
				.map((run) => run.errorMessage)
				.sort(),
		).toEqual(rejected.map(([error]) => error).sort())
		expect(
			consoleInfo.mock.calls.filter(
				([message]) => message === 'webhook-url-secret-only-authenticated',
			),
		).toEqual([])
		expect(jwksFetch).toHaveBeenCalledTimes(1)

		// The URL secret still gates the route: a valid JWT on a wrong URL is 404.
		expect(
			await statusOf('pubsub-push', {
				body,
				unsigned: true,
				urlSecret: 'wrong',
				headers: { authorization: `Bearer ${await mint()}` },
			}),
		).toBe(404)

		declareWebhook({
			name: 'pubsub-push',
			responseMode: 'sync',
			verification: { type: 'oidc-jwt', issuer, jwksUrl, audience },
		})
		const sync = await sendWebhook('pubsub-push', {
			body,
			unsigned: true,
			headers: { authorization: `Bearer ${await mint()}` },
		})
		expect(sync.status).toBe(200)
		expect(mocks.invokePackageExport).toHaveBeenCalledTimes(1)
		expect(invoked(-1).params.request.headers).not.toHaveProperty(
			'authorization',
		)

		const content = JSON.stringify({
			name: '@acme/push',
			exports: { './handle-sentry-webhook': './src/handle.ts' },
			kody: {
				description: 'OIDC push receiver',
				webhooks: [
					{
						name: 'pubsub-push',
						export: './handle-sentry-webhook',
						responseMode: 'sync',
						verification: {
							type: 'oidc-jwt',
							issuer,
							jwksUrl,
							audience,
						},
					},
				],
			},
		})
		mocks.loadPackageManifestBySourceId.mockResolvedValue({
			manifest: parseAuthoredPackageJson({ content, mode: 'published' }),
		})
		expect(
			await deliver(
				`Bearer ${await mint({ email: undefined, email_verified: undefined })}`,
			),
		).toBe(200)
		expect(mocks.invokePackageExport).toHaveBeenCalledTimes(2)
	} finally {
		vi.unstubAllGlobals()
	}
})
