import type { StagedCredentialImport } from './module-graph-workspace.ts'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { repoRelativeSourceFiles } from '#worker/repo/published-source-files.ts'
import { deleteKvKeysByPrefix } from '#worker/kv-delete.ts'
import { getRequestContext } from '#worker/request-context.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { observeCredentialNeedsD1 } from '#worker/credentials/credential-needs-d1-telemetry.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	createPromiseLruCacheByBinding,
	packageArtifactCacheBudget,
} from '#worker/package-registry/published-package-cache.ts'
import {
	hydrateWasmModuleRecords,
	wasmModuleRecordsForTemplate,
	writeWasmModuleRecord,
	type SerializedWasmModuleRef,
	type WasmModuleRecords,
} from './package-wasm-modules.ts'
import {
	deleteLinkedArtifactGroups,
	linkedArtifactCommitKvPrefix,
	restoreLinkedArtifactGroups,
	storeLinkedArtifactGroups,
} from './linked-artifact-store.ts'
import { repairInlinedFacadeBindingsInArtifact } from './inlined-facade-binding-repair.ts'
import { transferArtifactKey } from './transfer-artifact-keys.ts'
import {
	readTransferArtifactPublication,
	readTransferArtifactPublicationWithClock,
} from './transfer-artifact-publications.ts'
import {
	deletePublishedPayload,
	publishedPayloadChunkPrefix,
	putPublishedPayload,
	readPublishedPayloadJson,
	type PublishedPayloadReadBudget,
} from './published-payload-kv.ts'
import {
	isRepairableArtifactKind,
	repairGlobalObjectFetchReadsInArtifact,
	repairPreBindingPublishedArtifact,
} from './pre-binding-artifact-repair.ts'

const sourceSnapshotVersion = 1
const sourceManifestSnapshotVersion = 1
export const bundleArtifactVersion = 1
const sourceSnapshotPrefix = 'source-snapshot'
const sourceManifestSnapshotPrefix = 'source-manifest-snapshot'
const bundleArtifactPrefix = 'bundle-artifact'
const credentialNeedsVersion = 1
const credentialNeedsPrefix = 'credential-needs'
const packageAppCredentialNeedsCache = createPromiseLruCacheByBinding<unknown>({
	ttlMs: 15_000,
	byteBudget: packageArtifactCacheBudget,
})
const credentialStampVersion = 1
const credentialStampPrefix = 'credential-stamp'
const packageAppTemplateVersion = 1
const packageAppTemplatePrefix = 'package-app-template'
const packageAppClientPointerPrefix = 'package-app-client'
const packageAppInlineTemplateCharacterBudget = 4 * 1024 * 1024
// KV also caches misses; keep backfills and same-commit repairs from trailing for a day.
const publishedCommitCacheTtlSeconds = 120
// Bump when the credential-use scanner changes so stale answers are recomputed.
/**
 * Authoring publish check / stamp-scanner semantics version. Bump when a
 * same-commit republish must re-run checks (for example a stamp false-positive
 * fix). Missing or mismatched stored versions force a re-check instead of a
 * pure `already_published` short-circuit. v2: checks and snapshots honor
 * `.kodyignore`.
 */
export const publishChecksVersion = 2 as const
const publishChecksPrefix = 'publish-checks'

/**
 * `app` is the Worker fetch bundle loaded into the package-app isolate;
 * `app-client` is the browser ESM built from `kody.app.client` and served
 * as a fingerprinted static module (never loaded into an isolate).
 */
export type BundleArtifactKind =
	| 'app'
	| 'app-client'
	| 'importable-module'
	| 'job'
	| 'module'

export type BundleArtifactDependency = {
	sourceId: string
	publishedCommit: string
	kodyId: string
	packageName?: string
	/**
	 * Immutable saved-package UUID of the dependency, recorded at bundle time
	 * from the resolved saved-package row. This is bundler-controlled
	 * provenance: `packageStorage()` grants (see `createPackageStorageKodyTools`
	 * in `#worker/storage-runner.ts`) are derived from it, never from strings in
	 * module source. Absent on artifacts persisted before the field existed;
	 * those bundles carry no package-runtime stamps either, so nothing can
	 * claim the missing grant.
	 */
	packageId?: string
	/**
	 * True when the entry does not import this package directly: another
	 * dependency's reachable source statically imports it, so its stamped
	 * modules are inlined here too. Transitive ids join `packageStorage()` /
	 * secret-authority grants and static-call metering (innermost re-export
	 * layers). Popularity and republish staleness use direct dependencies
	 * only. Absent on artifacts persisted before the field existed; those
	 * recorded direct imports only.
	 */
	transitive?: true
	/**
	 * The dependency's own capability declaration at `publishedCommit`,
	 * recorded at bundle time. The app's effective capabilities include it
	 * (ADR 0089). Absent on artifacts persisted before the field existed.
	 */
	capabilities?: Array<string>
}

export function isDirectBundleDependency(
	dependency: BundleArtifactDependency,
): boolean {
	return dependency.transitive !== true
}

export type BundleArtifactDynamicDependency = {
	specifier: string
	packageName: string
	exportName: string
}

type SerializedWorkerLoaderModule =
	| string
	| {
			js?: string
			cjs?: string
			text?: string
			dataBase64?: string
			json?: object
			wasm?: SerializedWasmModuleRef
	  }

export type PublishedSourceSnapshot = {
	version: typeof sourceSnapshotVersion
	sourceId: string
	repoId: string
	entityKind: EntitySourceRow['entity_kind']
	entityId: string
	publishedCommit: string
	manifestPath: string
	sourceRoot: string
	/**
	 * Keyed from the repo root, like `manifestPath` (see
	 * `repoRelativeSourceFiles`). Entries written before #3569 may be
	 * keyed from `sourceRoot`; `packageSourceFiles` reads both.
	 */
	files: Record<string, string>
	createdAt: string
	/**
	 * When set, same-commit artifacts older than this timestamp are treated
	 * as leftovers from a prior snapshot rewrite. Used so an interrupted
	 * already_published rebuild cannot keep serving stale bundles after the
	 * snapshot now matches HEAD.
	 */
	invalidateArtifactsBefore?: string
	/**
	 * True when this KV entry was rebuilt from Artifacts git (or the local
	 * mock API) after a miss — not written by a real publish finalize.
	 * Loaders must not treat `createdAt` as the publish clock for npm-bundle
	 * rebuild windows (#3497).
	 */
	recoveredFromArtifacts?: true
}

export type PublishedSourceManifestSnapshot = {
	version: typeof sourceManifestSnapshotVersion
	sourceId: string
	publishedCommit: string
	manifestPath: string
	manifestContent: string
	createdAt: string
}

export type PublishedBundleArtifact = {
	version: typeof bundleArtifactVersion
	kind: BundleArtifactKind
	artifactName: string | null
	sourceId: string
	publishedCommit: string
	entryPoint: string
	mainModule: string
	modules: WorkerLoaderModules
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	credentialImports?: Array<StagedCredentialImport>
	packageContext: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null
	createdAt: string
	/**
	 * Set on bundles built with lexical package `fetch` (GHSA-5fv3-qv7j-rqf5).
	 * See `pre-binding-artifact-repair.ts`.
	 */
	packageBindingRewrite?: number
}

type StoredPublishedBundleArtifact = Omit<
	PublishedBundleArtifact,
	'modules'
> & {
	modules: Record<string, SerializedWorkerLoaderModule>
	/** Bytes or pointers for every `{ wasm: { sha256 } }` module entry. */
	wasmModules?: WasmModuleRecords
	/**
	 * Present on platform-injection-built artifacts from before decision
	 * 0057. Readers reject those payloads so Remix-injected modules stop
	 * serving without orphaning ordinary npm-backed v1 artifacts.
	 */
	remixVersion?: string
	remixUiVersion?: string
}

/**
 * True when a stored bundle artifact may keep serving. Rejects wrong
 * versions, missing modules, and platform-injection-built payloads that
 * stamped `remixVersion` / `remixUiVersion`.
 */
export function isUsableStoredPublishedBundleArtifact(artifact: {
	version?: unknown
	modules?: unknown
	remixVersion?: unknown
	remixUiVersion?: unknown
}) {
	if (artifact.version !== bundleArtifactVersion) return false
	if (typeof artifact.remixVersion === 'string') return false
	if (typeof artifact.remixUiVersion === 'string') return false
	return typeof artifact.modules === 'object' && artifact.modules != null
}

function getBundleArtifactsKv(env: Env) {
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	if (!kv) {
		throw new Error(
			'Missing BUNDLE_ARTIFACTS_KV binding for published runtime artifacts.',
		)
	}
	return kv
}

async function serializeWorkerLoaderModules(input: {
	env: Env
	modules: WorkerLoaderModules
}): Promise<{
	modules: Record<string, SerializedWorkerLoaderModule>
	wasmModules: WasmModuleRecords
}> {
	const wasmModules: WasmModuleRecords = {}
	const entries: Array<[string, SerializedWorkerLoaderModule]> = []
	for (const [path, module] of Object.entries(input.modules)) {
		if (typeof module === 'string') {
			entries.push([path, module])
			continue
		}
		let wasm: SerializedWasmModuleRef | undefined
		if (module.wasm !== undefined) {
			wasm = await writeWasmModuleRecord({
				env: input.env,
				bytes: module.wasm,
				records: wasmModules,
			})
		}
		entries.push([
			path,
			{
				...(module.js !== undefined ? { js: module.js } : {}),
				...(module.cjs !== undefined ? { cjs: module.cjs } : {}),
				...(module.text !== undefined ? { text: module.text } : {}),
				...(module.data !== undefined
					? { dataBase64: bytesToBase64(new Uint8Array(module.data)) }
					: {}),
				...(module.json !== undefined ? { json: module.json } : {}),
				...(wasm ? { wasm } : {}),
			} satisfies SerializedWorkerLoaderModule,
		])
	}
	return { modules: Object.fromEntries(entries), wasmModules }
}

async function deserializeWorkerLoaderModules(input: {
	env: Env
	modules: Record<string, SerializedWorkerLoaderModule>
	wasmModules: WasmModuleRecords | undefined
}): Promise<WorkerLoaderModules> {
	const wasmShas = Object.values(input.modules).flatMap((module) =>
		typeof module !== 'string' && module.wasm ? [module.wasm.sha256] : [],
	)
	const artifactRecordReads = new Map<
		string,
		Promise<WasmModuleRecords | null>
	>()
	const wasmBytes =
		wasmShas.length > 0
			? await hydrateWasmModuleRecords({
					env: input.env,
					records: input.wasmModules,
					shas: wasmShas,
					readArtifactRecords: (kvKey) => {
						let read = artifactRecordReads.get(kvKey)
						if (!read) {
							read = readPublishedPayloadJson<{
								wasmModules?: WasmModuleRecords
							}>(getBundleArtifactsKv(input.env), kvKey).then(
								(stored) => stored?.wasmModules ?? null,
							)
							artifactRecordReads.set(kvKey, read)
						}
						return read
					},
				})
			: null
	return Object.fromEntries(
		Object.entries(input.modules).map(([path, module]) => {
			if (typeof module === 'string') {
				return [path, module]
			}
			return [
				path,
				{
					...(module.js !== undefined ? { js: module.js } : {}),
					...(module.cjs !== undefined ? { cjs: module.cjs } : {}),
					...(module.text !== undefined ? { text: module.text } : {}),
					...(module.dataBase64 !== undefined
						? { data: base64ToBytes(module.dataBase64).buffer }
						: {}),
					...(module.json !== undefined ? { json: module.json } : {}),
					...(module.wasm !== undefined
						? { wasm: wasmBytes!.get(module.wasm.sha256)! }
						: {}),
				},
			]
		}),
	)
}

function normalizeArtifactName(artifactName: string | null | undefined) {
	return artifactName?.trim() || '_'
}

function normalizeEntryPoint(entryPoint: string) {
	return entryPoint.trim().replace(/^\.?\//, '')
}

export function buildPublishedSourceSnapshotKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${sourceSnapshotPrefix}:v${sourceSnapshotVersion}:${input.sourceId}:${input.publishedCommit}`
}

export function buildPublishedSourceManifestSnapshotKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${sourceManifestSnapshotPrefix}:v${sourceManifestSnapshotVersion}:${input.sourceId}:${input.publishedCommit}`
}

/** A package's credential needs closure at one publish (ADR 0068). */
export function buildPublishedCredentialNeedsKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${credentialNeedsPrefix}:v${credentialNeedsVersion}:${input.sourceId}:${input.publishedCommit}`
}

export async function readPublishedCredentialNeedsRevision(input: {
	env: Env
	userId: string
	sourceId: string
	publishedCommit: string
}) {
	const row = await observeCredentialNeedsD1('writer-read', () =>
		runOnD1Primary(() =>
			runD1WithRetry(() =>
				input.env.APP_DB.prepare(
					`SELECT needs.revision, needs.payload_json, needs.complete,
				(needs.complete = 1 AND needs.epoch = rollout.epoch) AS current
			FROM package_app_credential_needs needs
			JOIN entity_sources source ON source.id = needs.source_id
				AND source.user_id = needs.org_id AND source.entity_id = needs.package_id
				AND source.entity_kind = 'package'${andLiveDeletedAtSql('source')}
			JOIN saved_packages package ON package.id = needs.package_id
				AND package.user_id = needs.org_id AND package.source_id = source.id${andLiveDeletedAtSql('package')}
			JOIN package_app_credential_needs_rollout rollout ON rollout.id = 1
			WHERE needs.org_id = ? AND needs.source_id = ? AND needs.published_commit = ?`,
				)
					.bind(input.userId, input.sourceId, input.publishedCommit)
					.first<{
						revision: string
						payload_json: string
						complete: number
						current: number
					}>(),
			),
		),
	)
	return row
}

export type PublishedCredentialNeedsRevision = Awaited<
	ReturnType<typeof readPublishedCredentialNeedsRevision>
>

type CredentialNeedsWrite = {
	env: Env
	sourceId: string
	publishedCommit: string
	needs: unknown
	observedRevision?: PublishedCredentialNeedsRevision
} & (
	| { userId?: string; stagedTransfer?: undefined; packageId?: undefined }
	| { userId: string; stagedTransfer: true; packageId: string }
)

function liveCredentialNeedsLease(
	source: string,
	commit: string,
	token: string,
) {
	return `SELECT 1 FROM package_app_credential_needs_write_leases
		WHERE source_id = ${source} AND published_commit = ${commit}
			AND token = ${token} AND expires_at > unixepoch()`
}

export async function writePublishedCredentialNeeds(
	input: CredentialNeedsWrite,
) {
	if (!input.userId) return await writeCredentialNeedsRevision(input)
	const result = await withCredentialNeedsWriteLease(
		{ ...input, userId: input.userId },
		(token) => writeCredentialNeedsRevision(input, token),
	)
	if (result === null)
		throw new Error('A credential-needs write is in progress. Retry the write.')
}

async function withCredentialNeedsWriteLease<T>(
	input: {
		env: Env
		userId: string
		sourceId: string
		publishedCommit: string
		packageId?: string
	},
	run: (token: string) => Promise<T>,
): Promise<T | null> {
	const db = input.env.APP_DB
	const token = crypto.randomUUID()
	const acquired = await observeCredentialNeedsD1('writer-lease-acquire', () =>
		db
			.prepare(
				`INSERT INTO package_app_credential_needs_write_leases
			(org_id, package_id, source_id, published_commit, token, expires_at)
			SELECT ?1, COALESCE(?2, (
				SELECT entity_id FROM entity_sources WHERE id = ?3 AND user_id = ?1
			)), ?3, ?4, ?5, unixepoch() + 60
			ON CONFLICT (source_id, published_commit) DO UPDATE
			SET org_id = excluded.org_id, package_id = excluded.package_id,
				token = excluded.token, expires_at = excluded.expires_at
			WHERE package_app_credential_needs_write_leases.expires_at <= unixepoch()`,
			)
			.bind(
				input.userId,
				input.packageId ?? null,
				input.sourceId,
				input.publishedCommit,
				token,
			)
			.run(),
	)
	if (acquired.meta.changes !== 1) return null
	try {
		return await run(token)
	} finally {
		await observeCredentialNeedsD1('writer-lease-release', () =>
			db
				.prepare(
					`DELETE FROM package_app_credential_needs_write_leases
				WHERE source_id = ? AND published_commit = ? AND token = ?`,
				)
				.bind(input.sourceId, input.publishedCommit, token)
				.run(),
		)
	}
}

export async function reconcilePublishedCredentialNeedsKv(
	input: Parameters<typeof readPublishedCredentialNeedsRevision>[0],
	observed: NonNullable<PublishedCredentialNeedsRevision>,
	stored: unknown,
	dryRun: boolean,
): Promise<'skipped' | 'kvReconciled' | 'kvReconcileNeeded'> {
	if (JSON.stringify(stored) === observed.payload_json) return 'skipped'
	const kvMatches = async () =>
		JSON.stringify(await readPublishedCredentialNeeds(input)) ===
		observed.payload_json
	if (dryRun) return (await kvMatches()) ? 'skipped' : 'kvReconcileNeeded'

	const result = await withCredentialNeedsWriteLease(input, async (token) => {
		if (await kvMatches()) return 'skipped'
		const current = await readPublishedCredentialNeedsRevision(input)
		if (
			!current?.current ||
			current.revision !== observed.revision ||
			!(await hasLiveCredentialNeedsLease(input, token))
		)
			return 'kvReconcileNeeded'
		const kv = getBundleArtifactsKv(input.env)
		const key = buildPublishedCredentialNeedsKvKey(input)
		await putPublishedPayload(kv, key, current.payload_json)
		packageAppCredentialNeedsCache.for(kv).delete(key)
		return (await hasLiveCredentialNeedsLease(input, token))
			? 'kvReconciled'
			: 'kvReconcileNeeded'
	})
	return result ?? 'kvReconcileNeeded'
}

async function writeCredentialNeedsRevision(
	input: CredentialNeedsWrite,
	token?: string,
) {
	const kv = getBundleArtifactsKv(input.env)
	const key = buildPublishedCredentialNeedsKvKey(input)
	const payload = JSON.stringify(input.needs)
	const { APP_DB: db } = input.env
	let revision: string | undefined
	if (input.userId && !input.stagedTransfer) {
		const scope = [input.userId, input.sourceId, input.publishedCommit] as const
		const observed =
			input.observedRevision === undefined
				? await readPublishedCredentialNeedsRevision({
						...input,
						userId: input.userId,
					})
				: input.observedRevision
		const expectedRevision = observed?.revision ?? null
		revision = await observeCredentialNeedsD1('writer-prepare', async () => {
			if (observed?.complete === 0 && observed.payload_json !== payload)
				throw new Error(
					'A different credential-needs revision is pending. Retry the write.',
				)
			if (new TextEncoder().encode(payload).byteLength > 1_048_576) {
				if (input.observedRevision !== undefined)
					throw new Error('Credential needs exceed the D1 payload limit.')
				const result = await db
					.prepare(
						`DELETE FROM package_app_credential_needs
						WHERE org_id = ?1 AND source_id = ?2 AND published_commit = ?3 AND revision = ?4
							AND EXISTS (${liveCredentialNeedsLease('?2', '?3', '?5')})`,
					)
					.bind(...scope, expectedRevision, token)
					.run()
				if (expectedRevision !== null && result.meta.changes !== 1)
					throw new Error('Credential-needs revision changed. Retry the write.')
			} else {
				const revision = crypto.randomUUID()
				const result = await db
					.prepare(
						`INSERT INTO package_app_credential_needs
							(org_id, package_id, source_id, published_commit, epoch, revision, payload_json, complete)
						SELECT source.user_id, package.id, source.id, ?3,
							rollout.epoch, ?4, ?5, 0
						FROM entity_sources source
						JOIN saved_packages package ON package.id = source.entity_id
							AND package.source_id = source.id AND package.user_id = source.user_id${andLiveDeletedAtSql('package')}
						JOIN package_app_credential_needs_rollout rollout ON rollout.id = 1
						WHERE source.user_id = ?1 AND source.id = ?2 AND source.entity_kind = 'package'
							${andLiveDeletedAtSql('source')}
							AND EXISTS (${liveCredentialNeedsLease('?2', '?3', '?7')})
							AND (?6 IS NULL OR EXISTS (
								SELECT 1 FROM package_app_credential_needs previous
								WHERE previous.org_id = source.user_id AND previous.package_id = package.id
									AND previous.source_id = source.id AND previous.published_commit = ?3
									AND previous.revision = ?6
							))
						ON CONFLICT (org_id, package_id, source_id, published_commit) DO UPDATE
						SET epoch = excluded.epoch, revision = excluded.revision,
							payload_json = excluded.payload_json, complete = 0
						WHERE package_app_credential_needs.revision = ?6`,
					)
					.bind(...scope, revision, payload, expectedRevision, token)
					.run()
				if (result.meta.changes !== 1) {
					if (input.observedRevision !== undefined || expectedRevision !== null)
						throw new Error(
							'Credential-needs revision changed. Retry the write.',
						)
					const bootstrapSource = await runOnD1Primary(() =>
						runD1WithRetry(() =>
							db
								.prepare(
									`SELECT 1 FROM entity_sources source
								WHERE source.user_id = ?1 AND source.id = ?2 AND source.entity_kind = 'package'
									${andLiveDeletedAtSql('source')}
									AND NOT EXISTS (SELECT 1 FROM saved_packages WHERE id = source.entity_id)`,
								)
								.bind(input.userId, input.sourceId)
								.first(),
						),
					)
					if (!bootstrapSource)
						throw new Error(
							'Credential-needs revision changed. Retry the write.',
						)
					return undefined
				}
				return revision
			}
		})
	}
	if (token && !revision && !(await hasLiveCredentialNeedsLease(input, token)))
		throw new Error('Credential-needs write lease expired. Retry the write.')
	await putPublishedPayload(kv, key, payload)
	packageAppCredentialNeedsCache.for(kv).delete(key)
	if (revision) {
		await observeCredentialNeedsD1('writer-complete', async () => {
			const result = await db
				.prepare(
					`UPDATE package_app_credential_needs SET complete = 1
					WHERE org_id = ?1 AND source_id = ?2 AND published_commit = ?3 AND revision = ?4
						AND EXISTS (${liveCredentialNeedsLease('?2', '?3', '?5')})`,
				)
				.bind(
					input.userId,
					input.sourceId,
					input.publishedCommit,
					revision,
					token,
				)
				.run()
			if (result.meta.changes !== 1)
				throw new Error(
					'Credential-needs revision changed before completion. The write lease may have expired. Retry the write.',
				)
		})
	} else if (token && !(await hasLiveCredentialNeedsLease(input, token))) {
		throw new Error('Credential-needs write lease expired. Retry the write.')
	}
}

async function hasLiveCredentialNeedsLease(
	input: { env: Env; sourceId: string; publishedCommit: string },
	token: string,
) {
	return await observeCredentialNeedsD1('writer-read', () =>
		runOnD1Primary(() =>
			runD1WithRetry(() =>
				input.env.APP_DB.prepare(liveCredentialNeedsLease('?1', '?2', '?3'))
					.bind(input.sourceId, input.publishedCommit, token)
					.first(),
			),
		),
	)
}

export function prepareTransferCredentialNeedsCutoverStatement(input: {
	db: D1Database
	orgId: string
	packageId: string
	sourceId: string
	publishedCommit: string
	needs: unknown
}): D1PreparedStatement | null {
	const payload = JSON.stringify(input.needs)
	if (new TextEncoder().encode(payload).byteLength > 1_048_576) return null
	return input.db
		.prepare(
			`INSERT INTO package_app_credential_needs
				(org_id, package_id, source_id, published_commit, epoch, revision, payload_json, complete)
			SELECT ?1, ?2, ?3, ?4, rollout.epoch, ?5, ?6, 1
			FROM package_app_credential_needs_rollout rollout
			WHERE rollout.id = 1
			ON CONFLICT (org_id, package_id, source_id, published_commit) DO UPDATE
			SET epoch = excluded.epoch,
				revision = excluded.revision,
				payload_json = excluded.payload_json,
				complete = 1`,
		)
		.bind(
			input.orgId,
			input.packageId,
			input.sourceId,
			input.publishedCommit,
			crypto.randomUUID(),
			payload,
		)
}

async function readCompletePublishedCredentialNeedsFromD1(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Promise<unknown> {
	if (!input.env.APP_DB) return null
	const row = await observeCredentialNeedsD1('revision-read', async () => {
		try {
			return await runOnD1Primary(() =>
				runD1WithRetry(() =>
					input.env.APP_DB.prepare(
						`SELECT needs.payload_json
						FROM package_app_credential_needs needs
						JOIN entity_sources source ON source.id = needs.source_id
							AND source.user_id = needs.org_id
							AND source.entity_id = needs.package_id
							AND source.entity_kind = 'package'${andLiveDeletedAtSql('source')}
						JOIN saved_packages package ON package.id = needs.package_id
							AND package.user_id = needs.org_id
							AND package.source_id = source.id${andLiveDeletedAtSql('package')}
						WHERE needs.source_id = ? AND needs.published_commit = ?
							AND needs.complete = 1
						LIMIT 1`,
					)
						.bind(input.sourceId, input.publishedCommit)
						.first<{ payload_json: string }>(),
				),
			)
		} catch (error) {
			if (
				error instanceof Error &&
				/no such table: package_app_credential_needs\b/.test(error.message)
			) {
				return null
			}
			throw error
		}
	})
	return row ? JSON.parse(row.payload_json) : null
}

/** Reads the stored closure, optionally checking D1 on a KV miss. */
export async function readPublishedCredentialNeeds(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	packageAppCache?: boolean
	fallbackToD1?: boolean
}): Promise<unknown> {
	const kv = getBundleArtifactsKv(input.env)
	const key = buildPublishedCredentialNeedsKvKey(input)
	const readKv = () =>
		readPublishedPayloadJson(
			kv,
			key,
			input.packageAppCache
				? { cacheTtl: publishedCommitCacheTtlSeconds }
				: undefined,
		)
	let fromKv: unknown
	if (input.packageAppCache) {
		const cache = packageAppCredentialNeedsCache.for(kv)
		fromKv = await cache.getOrCreate({ cacheKey: key, create: readKv })
		if (fromKv === null) cache.delete(key)
	} else {
		fromKv = await readKv()
	}
	if (fromKv !== null || !input.fallbackToD1) return fromKv
	if ((await kv.get(key, 'text'))?.trim() === 'null') return null
	return await readCompletePublishedCredentialNeedsFromD1(input)
}

/** A package's sealed credential stamp at one publish (issue #3836). */
export function buildPublishedCredentialStampKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${credentialStampPrefix}:v${credentialStampVersion}:${input.sourceId}:${input.publishedCommit}`
}

export async function writePublishedCredentialStamp(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	stamp: unknown
}) {
	await putPublishedPayload(
		getBundleArtifactsKv(input.env),
		buildPublishedCredentialStampKvKey(input),
		JSON.stringify(input.stamp),
	)
}

/** The stored stamp as written, or null when that publish stored none. */
export async function readPublishedCredentialStamp(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Promise<unknown> {
	return await readPublishedPayloadJson(
		getBundleArtifactsKv(input.env),
		buildPublishedCredentialStampKvKey(input),
	)
}

export function buildPublishedPublishChecksKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${publishChecksPrefix}:v1:${input.sourceId}:${input.publishedCommit}`
}

type StoredPublishChecksRecord = {
	version: number
	publishedAttempt?: number
}

function bundleArtifactsKvSupportsGetPut(env: Env) {
	if (!hasPublishedRuntimeArtifacts(env)) return false
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	return (
		kv != null && typeof kv.get === 'function' && typeof kv.put === 'function'
	)
}

export async function writePublishedPublishChecksVersion(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	publishedAttempt?: number
	version?: typeof publishChecksVersion
}) {
	// Best-effort: unit stubs may set a truthy BUNDLE_ARTIFACTS_KV without
	// get/put, and a KV put must never unwind finalize after tip advance.
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return
	const record: StoredPublishChecksRecord = {
		version: input.version ?? publishChecksVersion,
		publishedAttempt: input.publishedAttempt,
	}
	try {
		await getBundleArtifactsKv(input.env).put(
			buildPublishedPublishChecksKvKey(input),
			JSON.stringify(record),
		)
	} catch (error) {
		console.warn('publish-checks-version write failed', {
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			error,
		})
	}
}

/**
 * Drop this tip's publish-checks seal so a retry of the same commit re-runs
 * checks instead of returning a sealed no-op. Used when a publish advanced the
 * tip but its artifact rebuild failed, so the publish did not succeed.
 */
export async function clearPublishedPublishChecksVersion(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}) {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return
	await getBundleArtifactsKv(input.env).delete(
		buildPublishedPublishChecksKvKey(input),
	)
}

/**
 * Stored authoring-check version for this tip, or null when never recorded
 * (pre-version publishes and failed attempts).
 */
export async function readPublishedPublishChecksVersion(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	publishedAttempt?: number
}): Promise<number | null> {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return null
	const raw = await getBundleArtifactsKv(input.env).get(
		buildPublishedPublishChecksKvKey(input),
		'json',
	)
	if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
		return null
	}
	// Publishing A after B reuses A's KV key. Its earlier success cannot
	// complete the new pointer move, even under the same checker version.
	// Permanent: old seals have no attempt. Only the original zero-generation
	// pointer can use one without rechecking an interrupted publish.
	const record = raw as Record<string, unknown>
	if (
		input.publishedAttempt !== undefined &&
		(record.publishedAttempt ?? 0) !== input.publishedAttempt
	)
		return null
	const version = record.version
	return typeof version === 'number' && Number.isFinite(version)
		? version
		: null
}

/** True when this tip was sealed under the current publish-checks semantics. */
export async function publishedPublishChecksAreCurrent(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	publishedAttempt?: number
}): Promise<boolean> {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) {
		// Local / test envs without a real KV cannot store a version; treat
		// matching tip as current so unit tests keep a true no-op short-circuit.
		return true
	}
	try {
		const stored = await readPublishedPublishChecksVersion(input)
		return stored === publishChecksVersion
	} catch (error) {
		// Fail open to re-check rather than skipping checks on a KV read error.
		console.warn('publish-checks-version read failed', {
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			error,
		})
		return false
	}
}

export function buildPublishedBundleArtifactKvKey(input: {
	sourceId: string
	publishedCommit: string
	kind: BundleArtifactKind
	artifactName?: string | null
	entryPoint: string
}) {
	return [
		bundleArtifactPrefix,
		`v${bundleArtifactVersion}`,
		input.sourceId,
		input.publishedCommit,
		input.kind,
		normalizeArtifactName(input.artifactName),
		normalizeEntryPoint(input.entryPoint),
	].join(':')
}

export function hasPublishedRuntimeArtifacts(env: Env) {
	return (
		(env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined })
			.BUNDLE_ARTIFACTS_KV != null
	)
}

const snapshotChunkChars = 64 * 1024

function* snapshotJsonChunks(
	snapshot: Omit<PublishedSourceSnapshot, 'files'>,
	files: Record<string, string>,
) {
	yield JSON.stringify(snapshot).slice(0, -1) + ',"files":{'
	let separator = ''
	for (const path of Object.keys(files)) {
		yield separator + JSON.stringify(path) + ':"'
		separator = ','
		const content = files[path]!
		for (let start = 0; start < content.length;) {
			let end = Math.min(start + snapshotChunkChars, content.length)
			const last = content.charCodeAt(end - 1)
			if (end < content.length && last >= 0xd800 && last <= 0xdbff) end--
			yield JSON.stringify(content.slice(start, end)).slice(1, -1)
			start = end
		}
		yield '"'
	}
	yield '}}'
}

function snapshotKvValue(snapshot: PublishedSourceSnapshot) {
	let chars = 0
	for (const path of Object.keys(snapshot.files)) {
		chars += path.length + snapshot.files[path]!.length + 6
		if (chars <= 4 * snapshotChunkChars) continue
		const { files, ...metadata } = snapshot
		const encoder = new TextEncoder()
		return function* () {
			let text = ''
			for (const part of snapshotJsonChunks(metadata, files)) {
				text += part
				if (text.length >= snapshotChunkChars) {
					yield encoder.encode(text)
					text = ''
				}
			}
			if (text) yield encoder.encode(text)
		}
	}
	return JSON.stringify(snapshot)
}

export async function writePublishedSourceSnapshot(input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	transfer?: { id: string; createdAt: string; write?: TransferPayloadWriter }
	resolvePublication?: true
	invalidateExistingArtifacts?: boolean
	/** Mark this write as a heal/backfill, not a publish finalize. */
	recoveredFromArtifacts?: boolean
}) {
	if (!input.source.published_commit) {
		return null
	}
	const files = repoRelativeSourceFiles({
		source: input.source,
		files: input.files,
	})
	const createdAt = input.transfer?.createdAt ?? new Date().toISOString()
	const identity = {
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	}
	const transferId =
		input.transfer?.id ??
		(input.resolvePublication || input.recoveredFromArtifacts
			? await readTransferArtifactPublication(input.env.APP_DB, identity)
			: undefined)
	const snapshot: PublishedSourceSnapshot = {
		version: sourceSnapshotVersion,
		sourceId: input.source.id,
		repoId: input.source.repo_id,
		entityKind: input.source.entity_kind,
		entityId: input.source.entity_id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		sourceRoot: input.source.source_root,
		files,
		createdAt,
		...(input.invalidateExistingArtifacts
			? { invalidateArtifactsBefore: createdAt }
			: {}),
		...(input.recoveredFromArtifacts ? { recoveredFromArtifacts: true } : {}),
	}
	const key = transferArtifactKey(
		buildPublishedSourceSnapshotKvKey({
			sourceId: input.source.id,
			publishedCommit: input.source.published_commit,
		}),
		transferId,
	)
	const manifestContent = files[input.source.manifest_path]
	if (typeof manifestContent !== 'string') {
		throw new Error(
			`Published source snapshot is missing manifest "${input.source.manifest_path}".`,
		)
	}
	const manifestKey = transferArtifactKey(
		buildPublishedSourceManifestSnapshotKvKey({
			sourceId: input.source.id,
			publishedCommit: input.source.published_commit,
		}),
		transferId,
	)
	const manifestSnapshot: PublishedSourceManifestSnapshot = {
		version: sourceManifestSnapshotVersion,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		manifestContent,
		createdAt: snapshot.createdAt,
	}
	const kv = getBundleArtifactsKv(input.env)
	const write =
		input.transfer?.write ??
		((key, value) => putPublishedPayload(kv, key, value))
	await Promise.all([
		write(key, snapshotKvValue(snapshot)),
		write(manifestKey, JSON.stringify(manifestSnapshot)),
		// Same-commit repair: drop the publish-time template so cold builds take
		// the identity-row path until the rebuild writes a fresh one.
		...(input.invalidateExistingArtifacts
			? [
					deletePublishedPayload(
						kv,
						transferArtifactKey(
							buildPackageAppWorkerTemplateKvKey(identity),
							transferId,
						),
					),
					deletePublishedPayload(
						kv,
						transferArtifactKey(
							buildPackageAppClientPointerKvKey(identity),
							transferId,
						),
					),
				]
			: []),
	])
	return key
}

export async function readPublishedSourceSnapshot(input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
	maxBytes?: number
	payloadBudget?: PublishedPayloadReadBudget
	transferId?: string | null
	/** A committed publication already read from D1, or null for a known miss. */
	publication?: Awaited<
		ReturnType<typeof readTransferArtifactPublicationWithClock>
	>
}) {
	if (!input.publishedCommit) return null
	const identity = { ...input, publishedCommit: input.publishedCommit }
	const publication =
		input.publication !== undefined
			? input.publication
			: input.transferId !== null
				? await readTransferArtifactPublicationWithClock(
						input.env.APP_DB,
						identity,
					)
				: null
	const key = transferArtifactKey(
		buildPublishedSourceSnapshotKvKey(identity),
		input.transferId ?? publication?.transfer_id,
	)
	const stored = await readPublishedPayloadJson(
		getBundleArtifactsKv(input.env),
		key,
		{
			maxBytes: input.maxBytes,
			...input.payloadBudget,
			onChunked: getRequestContext()?.fileRequest?.chunked,
		},
	)
	if (!stored || typeof stored !== 'object') return null
	const snapshot = stored as PublishedSourceSnapshot
	if (
		snapshot.version !== sourceSnapshotVersion ||
		snapshot.sourceId !== input.sourceId ||
		snapshot.publishedCommit !== input.publishedCommit
	) {
		return null
	}
	return !snapshot.recoveredFromArtifacts &&
		publication?.committed_at_ms != null &&
		(input.transferId === undefined ||
			input.transferId === publication.transfer_id) &&
		Date.parse(snapshot.createdAt) < publication.committed_at_ms
		? {
				...snapshot,
				createdAt: new Date(publication.committed_at_ms).toISOString(),
			}
		: snapshot
}

export async function hasPublishedSourceSnapshot(input: {
	env: Env
	source: EntitySourceRow
}): Promise<boolean> {
	if (!input.source.published_commit) return false
	const identity = {
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	}
	const transferId = sourceArtifactTransferId(input.source)
	const resolvedTransferId =
		transferId === undefined && typeof input.env.APP_DB?.prepare === 'function'
			? await readTransferArtifactPublication(input.env.APP_DB, identity)
			: transferId
	const key = transferArtifactKey(
		buildPublishedSourceSnapshotKvKey(identity),
		resolvedTransferId,
	)
	const kv = getBundleArtifactsKv(input.env)
	if (typeof kv?.get !== 'function') return false
	const stream = await kv.get(key, 'stream')
	if (!stream) return false
	if (typeof stream.cancel === 'function') {
		await stream.cancel()
	}
	return true
}

export async function loadPublishedSourceSnapshot(input: {
	env: Env
	userId: string
	source: EntitySourceRow
	payloadBudget?: PublishedPayloadReadBudget
}) {
	void input.userId
	return await readPublishedSourceSnapshot({
		env: input.env,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		transferId: sourceArtifactTransferId(input.source),
		payloadBudget: input.payloadBudget,
	})
}

function sourceArtifactTransferId(source: EntitySourceRow) {
	const publication = source.artifactPublication
	return publication?.publishedCommit === source.published_commit
		? publication.transferId
		: undefined
}

/**
 * True when the stored snapshot file map is the same set of paths and
 * contents as `files`. Missing snapshots never match, so callers can decide
 * whether an already_published refresh must rewrite KV.
 */
export function publishedSourceSnapshotFilesMatch(
	existing: PublishedSourceSnapshot | null | undefined,
	files: Record<string, string>,
) {
	if (!existing?.files) return false
	const existingKeys = Object.keys(existing.files)
	const nextKeys = Object.keys(files)
	if (existingKeys.length !== nextKeys.length) return false
	for (const key of nextKeys) {
		if (existing.files[key] !== files[key]) return false
	}
	return true
}

export async function readPublishedSourceManifestSnapshot(input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
	transferId?: string | null
}) {
	if (!input.publishedCommit) return null
	const identity = { ...input, publishedCommit: input.publishedCommit }
	const key = transferArtifactKey(
		buildPublishedSourceManifestSnapshotKvKey(identity),
		input.transferId === undefined
			? await readTransferArtifactPublication(input.env.APP_DB, identity)
			: input.transferId,
	)
	return sourceManifestSnapshotFor(
		identity,
		await readPublishedPayloadJson(getBundleArtifactsKv(input.env), key),
	)
}

/** `stored` when it is the manifest snapshot of this source at this commit. */
function sourceManifestSnapshotFor(
	identity: { sourceId: string; publishedCommit: string },
	stored: unknown,
) {
	if (!stored || typeof stored !== 'object') return null
	const snapshot = stored as PublishedSourceManifestSnapshot
	if (
		snapshot.version !== sourceManifestSnapshotVersion ||
		snapshot.sourceId !== identity.sourceId ||
		snapshot.publishedCommit !== identity.publishedCommit
	) {
		return null
	}
	return snapshot
}

/** The most keys one KV bulk read takes. */
const kvBulkReadMaxKeys = 100

/**
 * {@link loadPublishedSourceManifestSnapshot} for many sources, in one KV
 * bulk read per {@link kvBulkReadMaxKeys} sources. Only a head start: a
 * source is left out when its row does not carry `artifactPublication` for
 * its commit, when its snapshot is missing or stored in chunks, or when its
 * bulk read fails. Read those one at a time, which also recovers them.
 */
export async function loadPublishedSourceManifestSnapshots(input: {
	env: Env
	sources: ReadonlyArray<EntitySourceRow>
}): Promise<Map<string, PublishedSourceManifestSnapshot>> {
	const kv = getBundleArtifactsKv(input.env)
	const wanted = input.sources.flatMap((source) => {
		const transferId = sourceArtifactTransferId(source)
		if (!source.published_commit || transferId === undefined) return []
		const identity = {
			sourceId: source.id,
			publishedCommit: source.published_commit,
		}
		return [
			{
				identity,
				key: transferArtifactKey(
					buildPublishedSourceManifestSnapshotKvKey(identity),
					transferId,
				),
			},
		]
	})
	const snapshots = new Map<string, PublishedSourceManifestSnapshot>()
	await Promise.all(
		chunkArray(wanted, kvBulkReadMaxKeys).map(async (chunk) => {
			const stored = await kv
				.get(
					chunk.map((entry) => entry.key),
					'json',
				)
				.catch((error: unknown) => {
					reportHandledError('published-source-manifest-bulk-read', error)
					return null
				})
			if (!(stored instanceof Map)) return
			for (const { identity, key } of chunk) {
				const snapshot = sourceManifestSnapshotFor(identity, stored.get(key))
				if (snapshot) snapshots.set(identity.sourceId, snapshot)
			}
		}),
	)
	return snapshots
}

export async function loadPublishedSourceManifestSnapshot(input: {
	env: Env
	userId: string
	source: EntitySourceRow
}) {
	void input.userId
	return await readPublishedSourceManifestSnapshot({
		env: input.env,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		transferId: sourceArtifactTransferId(input.source),
	})
}

export async function persistPublishedSourceSnapshot(input: {
	env: Env
	userId: string
	source: EntitySourceRow
	snapshot: Pick<PublishedSourceSnapshot, 'files'>
	recoveredFromArtifacts?: boolean
}) {
	void input.userId
	return await writePublishedSourceSnapshot({
		env: input.env,
		source: input.source,
		files: input.snapshot.files,
		recoveredFromArtifacts: input.recoveredFromArtifacts,
	})
}

/** Publish clock for npm-bundle rebuild windows; recovered heals are not publishes. */
export function publishedSourceSnapshotCreatedAt(
	snapshot: Pick<
		PublishedSourceSnapshot,
		'createdAt' | 'recoveredFromArtifacts'
	> | null,
) {
	if (!snapshot || snapshot.recoveredFromArtifacts) return null
	return snapshot.createdAt
}

export async function persistPublishedSourceManifestSnapshot(input: {
	env: Env
	userId: string
	source: EntitySourceRow
	snapshot: Pick<PublishedSourceManifestSnapshot, 'manifestContent'>
}) {
	void input.userId
	if (!input.source.published_commit) return null
	const manifestSnapshot: PublishedSourceManifestSnapshot = {
		version: sourceManifestSnapshotVersion,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		manifestContent: input.snapshot.manifestContent,
		createdAt: new Date().toISOString(),
	}
	const key = buildPublishedSourceManifestSnapshotKvKey({
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
	const transferId = sourceArtifactTransferId(input.source)
	const scopedKey = transferArtifactKey(
		key,
		transferId === undefined
			? await readTransferArtifactPublication(
					input.env.APP_DB,
					manifestSnapshot,
				)
			: transferId,
	)
	await putPublishedPayload(
		getBundleArtifactsKv(input.env),
		scopedKey,
		JSON.stringify(manifestSnapshot),
	)
	return scopedKey
}

export async function deletePublishedSourceSnapshot(input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
}) {
	if (!input.publishedCommit) return
	await Promise.all([
		deletePublishedPayload(
			getBundleArtifactsKv(input.env),
			buildPublishedSourceSnapshotKvKey({
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
			}),
		),
		deletePublishedPayload(
			getBundleArtifactsKv(input.env),
			buildPublishedSourceManifestSnapshotKvKey({
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
			}),
		),
	])
}

export async function deletePublishedSourceSnapshotsForSource(
	db: D1Database,
	kv: KVNamespace,
	sourceId: string,
) {
	const { results } = await db
		.prepare(
			`SELECT published_commit, transfer_id
		 FROM committed_org_transfer_artifact_publications WHERE source_id = ?`,
		)
		.bind(sourceId)
		.all<{ published_commit: string; transfer_id: string }>()
	for (const {
		published_commit: publishedCommit,
		transfer_id: transferId,
	} of results) {
		const identity = { sourceId, publishedCommit }
		for (const key of transferSnapshotAndTemplateKeys(identity, transferId)) {
			await deletePublishedPayload(kv, key)
		}
		await deleteLinkedArtifactGroups({
			kv,
			prefix: linkedArtifactCommitKvPrefix(identity, transferId),
		})
	}
	await Promise.all(
		[
			buildPublishedSourceSnapshotKvKey({ sourceId, publishedCommit: '' }),
			buildPublishedSourceManifestSnapshotKvKey({
				sourceId,
				publishedCommit: '',
			}),
		].map((prefix) => deleteKvKeysByPrefix({ kv, prefix })),
	)
}

export async function writePublishedBundleArtifact(input: {
	env: Env
	artifact: PublishedBundleArtifact
	kvKey?: string
	transferId?: string
	stage?: {
		part: 'linked' | 'template' | 'bundle'
		write: TransferPayloadWriter
	}
}) {
	const kvKey = transferArtifactKey(
		input.kvKey ??
			buildPublishedBundleArtifactKvKey({
				sourceId: input.artifact.sourceId,
				publishedCommit: input.artifact.publishedCommit,
				kind: input.artifact.kind,
				artifactName: input.artifact.artifactName,
				entryPoint: input.artifact.entryPoint,
			}),
		input.transferId,
	)
	const kv = getBundleArtifactsKv(input.env)
	const serializedModules = await serializeWorkerLoaderModules({
		env: input.env,
		modules: input.artifact.modules,
	})
	const { modules, linkedArtifacts, linkedCharacters } =
		await storeLinkedArtifactGroups({
			kv,
			sourceId: input.artifact.sourceId,
			publishedCommit: input.artifact.publishedCommit,
			modules: serializedModules.modules,
			transferId: input.transferId,
			stage: input.stage && {
				write: input.stage.part === 'linked' ? input.stage.write : undefined,
			},
		})
	if (input.stage?.part === 'linked') return kvKey
	const hasWasmModules = Object.keys(serializedModules.wasmModules).length > 0
	const stored = {
		...input.artifact,
		modules,
		...(linkedArtifacts.length > 0 ? { linkedArtifacts } : {}),
	}
	const serialized = JSON.stringify(
		hasWasmModules
			? { ...stored, wasmModules: serializedModules.wasmModules }
			: stored,
	)
	const templateWasm = hasWasmModules && {
		wasmModules: wasmModuleRecordsForTemplate({
			records: serializedModules.wasmModules,
			artifactKvKey: kvKey,
		}),
	}
	// Keep indexed artifacts deduplicated and hash-verified; only the bounded
	// serving copy removes a serial KV lookup on each cold isolate.
	let template = templateWasm
		? JSON.stringify({ ...stored, ...templateWasm })
		: serialized
	if (
		input.artifact.kind === 'app' &&
		input.artifact.artifactName === null &&
		linkedArtifacts.length > 0 &&
		template.length + linkedCharacters <=
			packageAppInlineTemplateCharacterBudget
	) {
		const inline = JSON.stringify({
			...input.artifact,
			modules: serializedModules.modules,
			...templateWasm,
		})
		if (inline.length <= packageAppInlineTemplateCharacterBudget)
			template = inline
	}
	await Promise.all([
		(!input.stage || input.stage.part === 'bundle') &&
			(input.stage
				? input.stage.write(kvKey, serialized)
				: putPublishedPayload(kv, kvKey, serialized)),
		(!input.stage || input.stage.part === 'template') &&
			writePackageAppWorkerTemplatePart({
				kv,
				artifact: input.artifact,
				transferId: input.transferId,
				write: input.stage?.write,
				serialized: template,
			}),
	])
	return kvKey
}

type TransferPayloadWriter = (
	key: string,
	value: Parameters<typeof putPublishedPayload>[2],
) => Promise<void>

/** Publish-time worker template for the package app at one commit. */
export function buildPackageAppWorkerTemplateKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${packageAppTemplatePrefix}:v${packageAppTemplateVersion}:${input.sourceId}:${input.publishedCommit}`
}

/** The app's client module name at one commit (the template's other half). */
export function buildPackageAppClientPointerKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${packageAppClientPointerPrefix}:v${packageAppTemplateVersion}:${input.sourceId}:${input.publishedCommit}`
}

export function transferSnapshotAndTemplateKeys(
	input: { sourceId: string; publishedCommit: string },
	transferId: string,
) {
	return [
		buildPublishedSourceSnapshotKvKey(input),
		buildPublishedSourceManifestSnapshotKvKey(input),
		buildPackageAppWorkerTemplateKvKey(input),
		buildPackageAppClientPointerKvKey(input),
	].map((key) => transferArtifactKey(key, transferId))
}

type StoredPackageAppClientPointer = {
	version: typeof packageAppTemplateVersion
	sourceId: string
	publishedCommit: string
	entryPoint: string
	mainModule: string
}

/**
 * Publish writes the package-app worker template next to the bundle it
 * serves: the `app` bundle keyed by source + commit (no D1 identity row to
 * read first), and a pointer naming the `app-client` module. Request-time
 * work that must stay current (runtime module refresh, dynamic `kody:@…`
 * imports, mount, binding token, visitor) still runs per build.
 */
async function writePackageAppWorkerTemplatePart(input: {
	kv: KVNamespace
	artifact: PublishedBundleArtifact
	serialized: string
	transferId?: string
	write?: TransferPayloadWriter
}) {
	const { artifact } = input
	if (artifact.artifactName !== null) return
	const identity = {
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
	}
	if (artifact.kind === 'app') {
		const key = transferArtifactKey(
			buildPackageAppWorkerTemplateKvKey(identity),
			input.transferId,
		)
		if (input.write) await input.write(key, input.serialized)
		else
			await putPublishedPayload(input.kv, key, input.serialized, {
				omitIfOversized: true,
			})
		return
	}
	if (artifact.kind === 'app-client') {
		const pointer: StoredPackageAppClientPointer = {
			version: packageAppTemplateVersion,
			...identity,
			entryPoint: artifact.entryPoint,
			mainModule: artifact.mainModule,
		}
		const key = transferArtifactKey(
			buildPackageAppClientPointerKvKey(identity),
			input.transferId,
		)
		const value = JSON.stringify(pointer)
		if (input.write) await input.write(key, value)
		else
			await putPublishedPayload(input.kv, key, value, { omitIfOversized: true })
	}
}

export type PackageAppWorkerTemplateParts = {
	/** The published `app` bundle, or null when publish stored no template. */
	app: PublishedBundleArtifact | null
	/**
	 * The client module name; null when the app declares no client, and
	 * undefined when the pointer is missing (resolve it the old way).
	 */
	client: { mainModule: string } | null | undefined
}

/**
 * Read the publish-time template for `publishedCommit` in one KV round trip
 * (both halves in parallel). Packages published before templates existed
 * read nothing here, and callers fall back to the identity-row path.
 */
export async function readRawPackageAppWorkerTemplate(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	publication?: Promise<string | undefined>
}) {
	const transferId = await (input.publication ??
		readTransferArtifactPublication(input.env.APP_DB, input))
	const stored = await readPublishedPayloadJson(
		getBundleArtifactsKv(input.env),
		transferArtifactKey(buildPackageAppWorkerTemplateKvKey(input), transferId),
		{ cacheTtl: publishedCommitCacheTtlSeconds },
	)
	return {
		stored,
		transferId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	}
}

function isRawPackageAppTemplate(
	raw: unknown,
	identity: { sourceId: string; publishedCommit: string },
	transferId: string | undefined,
): raw is Awaited<ReturnType<typeof readRawPackageAppWorkerTemplate>> {
	return (
		typeof raw === 'object' &&
		raw !== null &&
		'stored' in raw &&
		'sourceId' in raw &&
		raw.sourceId === identity.sourceId &&
		'publishedCommit' in raw &&
		raw.publishedCommit === identity.publishedCommit &&
		'transferId' in raw &&
		raw.transferId === transferId
	)
}

export function isRawPackageAppTemplateFor(
	value: unknown,
	input: { sourceId: string; publishedCommit: string },
) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const artifact = value as Partial<StoredPublishedBundleArtifact>
	return (
		artifact.kind === 'app' &&
		artifact.artifactName === null &&
		artifact.sourceId === input.sourceId &&
		artifact.publishedCommit === input.publishedCommit &&
		typeof artifact.entryPoint === 'string' &&
		typeof artifact.mainModule === 'string' &&
		Array.isArray(artifact.dependencies) &&
		isUsableStoredPublishedBundleArtifact(artifact)
	)
}

export async function readPackageAppWorkerTemplate(input: {
	env: Env
	sourceId: string
	publishedCommit: string
	appEntry: string
	clientEntry: string | null
	rawApp?: Promise<unknown>
	publication?: Promise<string | undefined>
	diagnostics?: Pick<Console, 'warn' | 'info'>
	verify?: VerifyStoredBundleArtifact
	verifyClient?: (pointer: { mainModule: string }) => Promise<boolean>
}): Promise<PackageAppWorkerTemplateParts> {
	const kv = getBundleArtifactsKv(input.env)
	const identity = {
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	}
	const publication =
		input.publication ??
		readTransferArtifactPublication(input.env.APP_DB, identity)
	const appPending = (async () => {
		const transferId = await publication
		const prefetched = await input.rawApp
		const raw =
			prefetched === null
				? null
				: isRawPackageAppTemplate(prefetched, identity, transferId)
					? prefetched.stored
					: (
							await readRawPackageAppWorkerTemplate({
								...input,
								publication,
							})
						).stored
		return { raw, transferId }
	})()
		.then(({ raw, transferId }) =>
			restoreLinkedArtifactGroups({
				kv,
				stored: raw,
				transferId,
				diagnostics: input.diagnostics,
			}),
		)
		.then((stored) =>
			parseStoredPublishedBundleArtifact(
				input.env,
				stored,
				input.verify,
				input.diagnostics,
			),
		)
	const clientPending = (async () => {
		if (!input.clientEntry) return null
		const stored = await readPublishedPayloadJson(
			kv,
			transferArtifactKey(
				buildPackageAppClientPointerKvKey(identity),
				await publication,
			),
			{ cacheTtl: publishedCommitCacheTtlSeconds },
		)
		if (!stored || typeof stored !== 'object') return undefined
		const pointer = stored as Partial<StoredPackageAppClientPointer>
		if (
			pointer.version !== packageAppTemplateVersion ||
			pointer.sourceId !== input.sourceId ||
			pointer.publishedCommit !== input.publishedCommit ||
			pointer.entryPoint !== normalizeEntryPoint(input.clientEntry) ||
			typeof pointer.mainModule !== 'string'
		)
			return undefined
		const client = { mainModule: pointer.mainModule }
		return !input.verifyClient || (await input.verifyClient(client))
			? client
			: undefined
	})()
	clientPending.catch(() => {}) // Awaited unless the missing template makes it irrelevant.
	const app = await appPending
	const appMatches =
		app?.kind === 'app' &&
		app.sourceId === input.sourceId &&
		app.publishedCommit === input.publishedCommit &&
		app.entryPoint === normalizeEntryPoint(input.appEntry)
	return {
		app: appMatches ? app : null,
		client:
			!appMatches && input.clientEntry && input.verifyClient
				? undefined
				: await clientPending,
	}
}

export async function readPublishedBundleArtifact(input: {
	env: Env
	kvKey: string
	verify?: VerifyStoredBundleArtifact
	diagnostics?: Pick<Console, 'warn' | 'info'>
	payloadBudget?: () => PublishedPayloadReadBudget
	maxModules?: number
}) {
	const kv = getBundleArtifactsKv(input.env)
	const stored = await restoreLinkedArtifactGroups({
		kv,
		stored: await readPublishedPayloadJson(
			kv,
			input.kvKey,
			input.payloadBudget?.(),
		),
		diagnostics: input.diagnostics,
		kvKey: input.kvKey,
		payloadBudget: input.payloadBudget,
	})
	if (
		(input.maxModules !== undefined || input.payloadBudget) &&
		stored &&
		typeof stored === 'object'
	) {
		const artifact = stored as StoredPublishedBundleArtifact
		if (
			artifact.modules &&
			((input.maxModules !== undefined &&
				Object.keys(artifact.modules).length > input.maxModules) ||
				(input.payloadBudget &&
					Object.values(artifact.modules).some(
						(module) => typeof module !== 'string' && module.wasm,
					)))
		)
			return null
	}
	return await parseStoredPublishedBundleArtifact(
		input.env,
		stored,
		input.verify,
		input.diagnostics,
	)
}

type VerifyStoredBundleArtifact = (
	artifact: PublishedBundleArtifact,
) => Promise<boolean>

async function parseStoredPublishedBundleArtifact(
	env: Env,
	stored: unknown,
	verify?: VerifyStoredBundleArtifact,
	diagnostics?: Pick<Console, 'warn' | 'info'>,
): Promise<PublishedBundleArtifact | null> {
	if (!stored || typeof stored !== 'object') return null
	const artifact = stored as StoredPublishedBundleArtifact
	if (!isUsableStoredPublishedBundleArtifact(artifact)) {
		return null
	}
	const loaded: PublishedBundleArtifact = {
		version: artifact.version,
		kind: artifact.kind,
		artifactName: artifact.artifactName,
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
		entryPoint: artifact.entryPoint,
		mainModule: artifact.mainModule,
		dynamicDependencies: artifact.dynamicDependencies ?? [],
		dependencies: artifact.dependencies,
		...(Array.isArray(artifact.credentialImports) && {
			credentialImports: artifact.credentialImports,
		}),
		packageContext: artifact.packageContext
			? {
					...artifact.packageContext,
					sourceId: artifact.packageContext.sourceId ?? artifact.sourceId,
				}
			: null,
		modules: await deserializeWorkerLoaderModules({
			env,
			modules: artifact.modules,
			wasmModules: artifact.wasmModules,
		}),
		createdAt: artifact.createdAt,
		...(artifact.packageBindingRewrite === undefined
			? {}
			: { packageBindingRewrite: artifact.packageBindingRewrite }),
	}
	if (verify && !(await verify(loaded))) return null
	// Browser bundles (`app-client`) are served byte-identical: the pre-binding
	// repair imports the shared runtime module, which only resolves inside a
	// Worker isolate. Only isolate-loaded kinds get the read-time repair.
	if (!isRepairableArtifactKind(loaded.kind)) return loaded
	return repairInlinedFacadeBindingsInArtifact(
		await repairGlobalObjectFetchReadsInArtifact(
			await repairPreBindingPublishedArtifact(loaded, diagnostics),
			diagnostics,
		),
	)
}

export async function deletePublishedBundleArtifact(input: {
	env: Env
	kvKey: string
}) {
	await deletePublishedPayload(getBundleArtifactsKv(input.env), input.kvKey)
}

export async function deleteUnreferencedPublishedBundlesForSource(input: {
	kv: KVNamespace
	sourceId: string
	referencedKeys: ReadonlyArray<string>
	transferKeys?: ReadonlyArray<string>
}) {
	const retainedKeys = new Set(input.referencedKeys)
	for (const key of input.transferKeys ?? []) {
		if (!retainedKeys.has(key)) await deletePublishedPayload(input.kv, key)
	}
	const retainedChunkPrefixes = new Set(
		await Promise.all(input.referencedKeys.map(publishedPayloadChunkPrefix)),
	)
	await deleteKvKeysByPrefix({
		kv: input.kv,
		prefix: `${bundleArtifactPrefix}:v${bundleArtifactVersion}:${input.sourceId}:`,
		shouldDelete(key) {
			if (retainedKeys.has(key)) return false
			const chunkPrefix = key.split(':', 6).join(':') + ':'
			return !retainedChunkPrefixes.has(chunkPrefix)
		},
	})
}
