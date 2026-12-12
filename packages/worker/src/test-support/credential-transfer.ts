import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import { buildPublishedCredentialNeedsKvKey } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { scanCredentialSourceUsage } from '#worker/package-transfer/credentials.ts'
import { runOrgTransferApply } from '#worker/package-transfer/apply-workflow.ts'
import { packageTransferScope } from '#worker/package-transfer/run.ts'
import {
	createEffects,
	dst,
	env as cryptoEnv,
	seed,
	src,
	now,
	pkgA,
	pkgC,
} from '#worker/test-support/org-transfer.ts'

export const kvValues = new Map<string, string>()
let artifactWrites = 0
export const kvGets: Array<string> = []
// A fake clock the bundle reads advance, so a test can make reads as slow
// as production's without waiting.
let clockMs = 0
export function resetClock() {
	clockMs = 0
}
export let msPerRead = 0
export function setMsPerRead(ms: number) {
	msPerRead = ms
}
export const slowClock = () => clockMs
const kv = {
	get: async (key: string, options?: string | { type?: string }) => {
		kvGets.push(key)
		clockMs += msPerRead
		const value = kvValues.get(key) ?? null
		const type = typeof options === 'string' ? options : options?.type
		if (value !== null && type === 'stream') return new Blob([value]).stream()
		if (value !== null && type === 'arrayBuffer')
			return new Blob([value]).arrayBuffer()
		return value !== null && type === 'json' ? JSON.parse(value) : value
	},
} as unknown as KVNamespace
export const cacheValues = new Map<
	string,
	{ value: string; ttl: number | undefined }
>()
const cacheKv = {
	get: async (key: string, type?: string) => {
		const value = cacheValues.get(key)?.value ?? null
		return value !== null && type === 'json' ? JSON.parse(value) : value
	},
	put: async (
		key: string,
		value: string,
		options?: { expirationTtl?: number },
	) => {
		cacheValues.set(key, { value, ttl: options?.expirationTtl })
	},
} as unknown as KVNamespace

beforeEach(() => {
	kvValues.clear()
	kvGets.length = 0
	cacheValues.clear()
	clockMs = 0
	msPerRead = 0
})

/** `src` is Brad's personal org; he owns `dst` too. */
export async function seedCredential() {
	const seeded = await seed()
	const { sqlite } = seeded
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('bradhave', 'brad@example.com', 'x', 'person-brad', ?)`,
		)
		.run(src)
	sqlite.exec(
		`INSERT INTO user_roles (user_id, role_id)
		 SELECT u.id, r.id FROM users u, roles r
		 WHERE u.stable_user_id = 'person-brad' AND r.name = 'admin'`,
	)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, 'person-brad', 'owner', ?)`,
		)
		.run(src, now)
	sqlite
		.prepare(
			`UPDATE secret_entries SET
				allowed_hosts = '["api.example.com"]',
				allowed_packages = ?,
				placement_json = '{"header":"Authorization"}',
				provider = 'example',
				updated_at = ?
			 WHERE name = 'API_KEY'`,
		)
		.run(JSON.stringify([pkgA]), now)
	const credentialId = idOf(sqlite, 'API_KEY')
	sqlite
		.prepare(
			`INSERT INTO credential_local_read_settings (credential_id, org_id, enabled, updated_at) VALUES (?, ?, 1, ?)`,
		)
		.run(credentialId, src, now)
	sqlite
		.prepare(
			`INSERT INTO credential_fill_placement_opt_ins (credential_id, query, path, body, source, updated_at)
			 VALUES (?, 1, 0, 0, 'owner', ?)`,
		)
		.run(credentialId, now)
	// Every source package has a published bundle and a needs closure.
	for (const kodyId of ['alpha', 'beta', 'gamma']) {
		insertArtifact(sqlite, { kodyId })
	}
	return { ...seeded, credentialId }
}

export function idOf(sqlite: DatabaseSync, name: string) {
	const row = sqlite
		.prepare(`SELECT id FROM secret_entries WHERE name = ?`)
		.get(name) as { id: string }
	return row.id
}

export function insertArtifact(
	sqlite: DatabaseSync,
	input: {
		kodyId: string
		code?: string
		dependencies?: Array<Record<string, unknown>>
		needs?: Array<unknown>
		kind?: 'importable-module' | 'module'
	},
) {
	const sourceId = `src-${input.kodyId}`
	const kvKey = `kv-${input.kodyId}`
	sqlite
		.prepare(`DELETE FROM published_bundle_artifacts WHERE source_id = ?`)
		.run(sourceId)
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, entry_point,
				kv_key, dependencies_json, created_at, updated_at
			) VALUES (?, ?, ?, 'commit-1', ?, 'index.ts', ?, ?, ?, ?)`,
		)
		.run(
			`artifact-${input.kodyId}`,
			src,
			sourceId,
			input.kind ?? 'importable-module',
			kvKey,
			JSON.stringify(input.dependencies ?? []),
			now,
			new Date(Date.parse(now) + (artifactWrites += 1)).toISOString(),
		)
	kvValues.set(kvKey, input.code ?? 'export default () => 1')
	kvValues.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId,
			publishedCommit: 'commit-1',
		}),
		JSON.stringify(input.needs ?? []),
	)
}

export const gammaDependency = {
	sourceId: 'src-gamma',
	publishedCommit: 'commit-1',
	kodyId: 'gamma',
	packageName: '@bradhave/gamma',
	packageId: pkgC,
}

export function declareExampleNeed(sqlite: DatabaseSync, kodyId: string) {
	insertArtifact(sqlite, {
		kodyId,
		needs: [
			{
				key: 'example',
				provider: 'example',
				description: 'API.',
				multiple: false,
			},
		],
	})
}

export async function transfer(input: {
	db: D1Database
	from: OwnerId
	to: OwnerId
	credentialIds: Array<string>
	packageIds?: Array<string>
	mode: 'dry-run' | 'apply'
	expectedFingerprint?: string
	nowMs?: () => number
	applyGate?: Parameters<typeof packageTransferScope>[0]['applyGate']
}) {
	return await runOrgResourceTransfer({
		db: input.db,
		effects: createEffects({ db: input.db, calls: [], backups: [] }),
		actorUserId: 'person-brad',
		fromOrgId: input.from,
		toOrgId: input.to,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		scope: {
			...packageTransferScope({
				env: {
					APP_DB: input.db,
					BUNDLE_ARTIFACTS_KV: kv,
					CREDENTIAL_USE_CACHE_KV: cacheKv,
					...cryptoEnv,
				} as unknown as Env,
				baseUrl: 'https://kody.test',
				packageIds: input.packageIds ?? [],
				credentialIds: input.credentialIds,
				transferId: `transfer-${crypto.randomUUID()}`,
				nowMs: input.nowMs,
				applyGate: input.applyGate,
			}),
			freezeStorage: undefined,
		},
	})
}

export function testEnv(db: D1Database) {
	return {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: kv,
		CREDENTIAL_USE_CACHE_KV: cacheKv,
		...cryptoEnv,
	} as unknown as Env
}

export async function scanUsage(input: {
	db: D1Database
	credentialIds: Array<string>
	packageIds?: Array<string>
	cursor?: string | null
	budget?: Parameters<typeof scanCredentialSourceUsage>[0]['budget']
	nowMs?: () => number
}) {
	return await scanCredentialSourceUsage({
		env: testEnv(input.db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set(input.credentialIds),
		packageIds: new Set(input.packageIds ?? []),
		cursor: input.cursor ?? null,
		budget: input.budget,
		nowMs: input.nowMs,
	})
}

export function addPackage(sqlite: DatabaseSync, kodyId: string, code: string) {
	const id = crypto.randomUUID()
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, 'desc', ?)`,
		)
		.run(id, src, `@bradhave/${kodyId}`, kodyId, `src-${kodyId}`)
	sqlite
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
		)
		.run(`src-${kodyId}`, src, kodyId, `repo-${kodyId}`, now, now)
	insertArtifact(sqlite, { kodyId, code, dependencies: [] })
	return id
}

type StepConfig = { retries?: { limit: number } }
/** Runs steps like Workflows: JSON round-trip outputs, bounded retries. */
export function fakeStep(
	hooks: {
		before?: (name: string, attempt: number) => void | Promise<void>
	} = {},
) {
	const names: Array<string> = []
	const outputs: Array<string> = []
	const step = {
		do: async (
			name: string,
			configOrFn: StepConfig | (() => Promise<unknown>),
			maybeFn?: () => Promise<unknown>,
		) => {
			const config = typeof configOrFn === 'function' ? {} : configOrFn
			const fn = typeof configOrFn === 'function' ? configOrFn : maybeFn!
			const attempts = (config.retries?.limit ?? 0) + 1
			for (let attempt = 1; ; attempt += 1) {
				names.push(name)
				try {
					await hooks.before?.(name, attempt)
					const output = JSON.stringify((await fn()) ?? null)
					outputs.push(output)
					return JSON.parse(output)
				} catch (error) {
					if (attempt >= attempts) throw error
				}
			}
		},
	}
	return { names, outputs, step: step as never }
}

export function workflowTransfer(db: D1Database, nowMs?: () => number) {
	return (async (input: {
		fromOrgId: string
		toOrgId: string
		packageIds: Array<string>
		credentialIds?: Array<string>
		mode: 'dry-run' | 'apply'
		expectedFingerprint?: string
		applyGate?: () => Promise<Array<never>>
		beforeCommit?: Parameters<typeof packageTransferScope>[0]['beforeCommit']
		transferId?: string
	}) =>
		await runOrgResourceTransfer({
			db,
			effects: createEffects({ db, calls: [], backups: [] }),
			actorUserId: 'person-brad',
			fromOrgId: input.fromOrgId,
			toOrgId: input.toOrgId,
			mode: input.mode,
			skipOrphans: false,
			expectedFingerprint: input.expectedFingerprint,
			scope: {
				...packageTransferScope({
					env: testEnv(db),
					baseUrl: 'https://kody.test',
					packageIds: input.packageIds,
					credentialIds: input.credentialIds,
					transferId: input.transferId ?? `transfer-${crypto.randomUUID()}`,
					nowMs,
					applyGate: input.applyGate,
					beforeCommit: input.beforeCommit,
				}),
				freezeStorage: undefined,
			},
		})) as never
}

export async function startWorkflow(input: {
	db: D1Database
	credentialId: string
	packageIds?: Array<string>
	expectedFingerprint: string
	step: ReturnType<typeof fakeStep>['step']
	nowMs?: () => number
	maxScanSteps?: number
	transfer?: never
	instanceId?: string
	env?: Env
}) {
	return await runOrgTransferApply({
		env: input.env ?? testEnv(input.db),
		instanceId: input.instanceId ?? 'org-transfer-test',
		payload: {
			actor: { userId: 'person-brad', username: 'bradhave' },
			baseUrl: 'https://kody.test',
			fromOrgId: src,
			toOrgId: dst,
			packageIds: input.packageIds ?? [],
			credentialIds: [input.credentialId],
			expectedFingerprint: input.expectedFingerprint,
		},
		step: input.step,
		nowMs: input.nowMs,
		maxScanSteps: input.maxScanSteps,
		transfer: input.transfer ?? workflowTransfer(input.db, input.nowMs),
	})
}
