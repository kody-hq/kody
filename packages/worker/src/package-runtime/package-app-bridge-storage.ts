import {
	kodyDevStorageLatencyMs,
	withKodyDevStorageLatency,
} from '#worker/package-runtime/kody-dev-simulation.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { packageAppAnonymousVisitTicketPrefix } from './package-app-visit-ticket.ts'
import { tracePackageAppPhase } from './package-app-tracing.ts'
import {
	buildPackageAppStorageId,
	buildPackageStorageId,
} from '#worker/storage-ids.ts'
import { packageAppDefaultId } from '@kody-internal/shared/package-app-id.ts'
import { registerActivePreviewStorage } from '#worker/package-previews/repo.ts'
import {
	previewRuntimeStorageId,
	previewStoragePrefix,
} from '#worker/package-previews/runtime-identity.ts'
import {
	assertPackageStorageReadOnlySql,
	createPackageStorageOwnerOnlyMessage,
	isReadOnlyPackageStorageCall,
	packageStorageReadOnlyWriteMessage,
	createStorageBytesEntitlementRunCache,
	writeStorageWithinEntitlement,
	writeStorageSqlBatchWithinEntitlement,
	storageSqlNeedsWriteEntitlement,
	storageRunnerRpc,
} from '#worker/storage-runner.ts'
import {
	estimateEntitlementStorageEntryByteDelta,
	estimateEntitlementStorageSqlWriteBytes,
} from '#worker/entitlements/service.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { PackageAppCapabilitiesBridge } from './package-app-bridge-capabilities.ts'
import {
	packageAppStorageTiming,
	type AppStorageInput,
} from './package-app-bridge-shared.ts'

export class PackageAppStorageBridge extends PackageAppCapabilitiesBridge {
	protected getStorageRunner(
		storageId: string,
		packageAppVisitorUserId?: string,
		billedOrgId?: OwnerId,
		packageAppVisitorProfileId?: string,
	) {
		const runner = storageRunnerRpc({
			env: this.env,
			userId: this.ctx.props.userId,
			storageId,
			...(packageAppVisitorUserId !== undefined
				? { packageAppVisitorUserId }
				: {}),
			...(packageAppVisitorProfileId ? { packageAppVisitorProfileId } : {}),
			...(billedOrgId ? { meterUserId: billedOrgId } : {}),
		})
		const latencyMs = kodyDevStorageLatencyMs(this.env)
		return latencyMs > 0 ? withKodyDevStorageLatency(runner, latencyMs) : runner
	}

	protected async resolveRuntimeStorageId(storageId: string) {
		const { preview, userId } = this.ctx.props
		if (!preview) return storageId
		const scopedId = previewRuntimeStorageId(
			preview.id,
			storageId,
			preview.storageGeneration,
		)
		const registered = await registerActivePreviewStorage({
			db: this.env.APP_DB,
			id: preview.id,
			artifactDigest: preview.artifactDigest,
			orgId: userId,
			storageId: scopedId,
		})
		if (!registered) throw new Error('Preview runtime is unavailable.')
		return scopedId
	}

	protected readonly storageBytesEntitlementCache =
		createStorageBytesEntitlementRunCache()

	protected async writeStorageAllowed<T>(
		input: { storageId: string } & Pick<
			Parameters<typeof writeStorageWithinEntitlement<T>>[0],
			'method' | 'write' | 'legacyRequested' | 'legacyWrite'
		>,
	) {
		return await writeStorageWithinEntitlement<T>({
			env: this.env,
			userId: this.ctx.props.userId,
			email: this.ctx.props.email,
			cache: this.storageBytesEntitlementCache,
			...input,
		})
	}

	/**
	 * Security model for package-app storage:
	 * - Raw `storage*` methods are namespace-locked to this app's internal
	 *   `${packageId}:…` buckets. The bridge stub is reachable from
	 *   user code via `Object.create(env)`, so these methods must never accept
	 *   arbitrary same-user ids (`package:…`, raw package ids, `job:…`).
	 * - `package:{…}` durable buckets are reached only through the
	 *   grant-validated `packageStorage*` methods (`assertPackageStorageGranted`
	 *   from bundler-controlled provenance).
	 */
	protected assertAppOwnedStorageId(storageId: string) {
		const normalizedStorageId = storageId.trim()
		if (!normalizedStorageId) {
			throw new Error('Package app storage requires a non-empty storage id.')
		}
		const packageId = this.ctx.props.packageId
		if (
			!normalizedStorageId.startsWith(previewStoragePrefix) &&
			normalizedStorageId.startsWith(`${packageId}:`)
		) {
			// `${packageId}:app:…` is an app's private bucket. Only the serving
			// app's own bucket is in reach, so a sibling app cannot name it here.
			if (
				normalizedStorageId.startsWith(`${packageId}:app:`) &&
				normalizedStorageId !==
					buildPackageAppStorageId(
						packageId,
						this.ctx.props.appId ?? packageAppDefaultId,
					)
			) {
				throw new Error(
					`Package app storage id "${normalizedStorageId}" is another app's private bucket.`,
				)
			}
			return normalizedStorageId
		}
		throw new Error(
			`Package app storage id "${normalizedStorageId}" is outside this app's namespace. ` +
				`Raw storage methods only accept ids prefixed with "${packageId}:". ` +
				'Saved-package durable buckets use packageStorage() and are gated by bundler provenance grants.',
		)
	}

	/**
	 * Bucket owner for a `packageStorage*` call (GHSA-5fv3). The grant set
	 * says which buckets this run may touch; only a trusted per-package
	 * binding (`boundPackageId`, set by `packageBoundCall` after the
	 * capability check) says whose code is calling. Unbound calls act as the
	 * run package, so a caller-named granted id cannot reach another
	 * package's bucket.
	 */
	protected resolvePackageStorageOwner(
		requestedPackageId: unknown,
		boundPackageId: string | null,
	) {
		const packageId = this.assertPackageStorageGranted(
			typeof requestedPackageId === 'string' ? requestedPackageId : '',
		)
		const ownerPackageId =
			boundPackageId?.trim() || this.ctx.props.packageId.trim() || null
		if (packageId !== ownerPackageId) {
			throw new Error(createPackageStorageOwnerOnlyMessage(packageId))
		}
		return packageId
	}

	/**
	 * The bucket a `packageStorage*` call reaches. `app: true` is the serving
	 * app's private bucket (`packageStorage({ scope: 'app' })`): only the app's
	 * own package may ask, and the app id comes from the host-set props, so
	 * one app cannot name another app's bucket. Otherwise it is the package
	 * bucket every app, job, and export of the package shares.
	 */
	protected packageStorageBucketId(packageId: string, input: unknown) {
		const wantsAppBucket =
			input !== null &&
			typeof input === 'object' &&
			(input as { app?: unknown }).app === true
		if (!wantsAppBucket) return buildPackageStorageId(packageId)
		if (packageId !== this.ctx.props.packageId) {
			throw new Error(
				"packageStorage({ scope: 'app' }) is only available to the app's own package.",
			)
		}
		return buildPackageAppStorageId(
			packageId,
			this.ctx.props.appId ?? packageAppDefaultId,
		)
	}

	/**
	 * Read-only storage: a call from a `readOnlyPackageStorage()` handle, or
	 * any call on a bucket this app version's grant only lets it read.
	 */
	protected isPackageStorageReadOnly(packageId: string, input: unknown) {
		return (
			isReadOnlyPackageStorageCall(input) ||
			(this.ctx.props.readOnlyPackageStorageIds ?? []).includes(packageId)
		)
	}

	protected assertPackageStorageWritable(packageId: string, input: unknown) {
		if (this.isPackageStorageReadOnly(packageId, input)) {
			throw new Error(packageStorageReadOnlyWriteMessage)
		}
	}

	/** Facet storage meters to the visit's billed org (ADR 0095). */
	private async facetAttribution(visitTicket?: string | null) {
		if (
			this.ctx.props.preview?.target !== 'prod' &&
			visitTicket?.trim().startsWith(packageAppAnonymousVisitTicketPrefix)
		) {
			return {}
		}
		const visit = await this.requireActingVisit(visitTicket)
		return {
			billedOrgId: visit?.billing?.orgId,
			packageAppVisitorUserId: visit?.visitor.userId,
			packageAppVisitorProfileId: visit?.credentialProfileId ?? undefined,
		}
	}

	async storageGet(input: AppStorageInput & { key: string }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			(await this.facetAttribution(input.visitTicket)).billedOrgId,
		).getValue({
			key: input.key,
		})
	}

	async storageList(
		input: AppStorageInput & {
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
		},
	) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.getStorageRunner(
			storageId,
			undefined,
			(await this.facetAttribution(input.visitTicket)).billedOrgId,
		).listValues({
			prefix: input.prefix,
			pageSize: input.pageSize,
			startAfter: input.startAfter,
		})
	}

	protected async sqlQueryWithEntitlement(input: {
		storageId: string
		query: string
		params?: Array<unknown>
		writable: boolean
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		// package app bridges always mark packageStorage SQL writable, so skip
		// the all-bucket fan-out for pure reads and idempotent DDL.
		const runner = this.getStorageRunner(
			input.storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		)
		return await tracePackageAppPhase('kody.app.storage_sql', async () => {
			if (input.writable && storageSqlNeedsWriteEntitlement(input.query)) {
				return await this.writeStorageAllowed({
					storageId: input.storageId,
					method: 'sqlQueryWithinLimit',
					write: (maxDatabaseBytes) =>
						withDeadline(
							{
								label: 'runner.sql_query_within_limit',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								runner.sqlQueryWithinLimit({
									query: input.query,
									params: input.params,
									maxDatabaseBytes,
								}),
						),
					legacyRequested: () =>
						estimateEntitlementStorageSqlWriteBytes({
							query: input.query,
							params: input.params,
						}),
					legacyWrite: () =>
						withDeadline(
							{
								label: 'runner.sql_query',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								runner.sqlQuery({
									query: input.query,
									params: input.params,
									writable: input.writable,
								}),
						),
				})
			}
			return await withDeadline(
				{
					label: 'runner.sql_query',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.sqlQuery({
						query: input.query,
						params: input.params,
						writable: input.writable,
					}),
			)
		})
	}

	protected async setValueWithEntitlement(input: {
		storageId: string
		key: string
		value: unknown
		packageAppVisitorUserId?: string
		packageAppVisitorProfileId?: string
		billedOrgId?: OwnerId
	}) {
		const runner = this.getStorageRunner(
			input.storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		)
		return await this.writeStorageAllowed({
			storageId: input.storageId,
			method: 'setValueWithinLimit',
			write: (maxDatabaseBytes) =>
				withDeadline(
					{
						label: 'runner.set_value_within_limit',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						runner.setValueWithinLimit({
							key: input.key,
							value: input.value,
							maxDatabaseBytes,
						}),
				),
			legacyRequested: async () => {
				const existing = await withDeadline(
					{
						label: 'runner.get_value',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => runner.getValue({ key: input.key }),
				)
				return estimateEntitlementStorageEntryByteDelta({
					next: { key: input.key, value: input.value },
					existing:
						existing.value === null
							? null
							: { key: input.key, value: existing.value },
				})
			},
			legacyWrite: () =>
				withDeadline(
					{
						label: 'runner.set_value',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => runner.setValue({ key: input.key, value: input.value }),
				),
		})
	}

	async storageSql(
		input: AppStorageInput & {
			query: string
			params?: Array<unknown>
			writable?: boolean
		},
	) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.sqlQueryWithEntitlement({
			storageId,
			query: input.query,
			params: input.params,
			writable: input.writable ?? false,
			...(await this.facetAttribution(input.visitTicket)),
		})
	}

	async storageSet(input: AppStorageInput & { key: string; value: unknown }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		return await this.setValueWithEntitlement({
			storageId,
			key: input.key,
			value: input.value,
			...(await this.facetAttribution(input.visitTicket)),
		})
	}

	async storageDelete(input: AppStorageInput & { key: string }) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		const visit = await this.facetAttribution(input.visitTicket)
		return await this.getStorageRunner(
			storageId,
			visit.packageAppVisitorUserId,
			visit.billedOrgId,
			visit.packageAppVisitorProfileId,
		).deleteValue({
			key: input.key,
		})
	}

	async storageClear(input: AppStorageInput) {
		const storageId = await this.resolveRuntimeStorageId(
			this.assertAppOwnedStorageId(input.storageId),
		)
		const visit = await this.facetAttribution(input.visitTicket)
		return await this.getStorageRunner(
			storageId,
			visit.packageAppVisitorUserId,
			visit.billedOrgId,
			visit.packageAppVisitorProfileId,
		).clearStorage()
	}

	async packageStorageGet(input: {
		packageId: string
		key: string
		readOnly?: boolean
	}) {
		return await this.packageStorageGetAs(null, input)
	}

	async packageStorageList(input: {
		packageId: string
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
		readOnly?: boolean
	}) {
		return await this.packageStorageListAs(null, input)
	}

	async packageStorageSql(input: {
		packageId: string
		query: string
		params?: Array<unknown>
		writable?: boolean
		readOnly?: boolean
	}) {
		return await this.packageStorageSqlAs(null, input)
	}

	async packageStorageSet(input: {
		packageId: string
		key: string
		value: unknown
		readOnly?: boolean
	}) {
		return await this.packageStorageSetAs(null, input)
	}

	async packageStorageSqlBatch(input: {
		packageId: string
		statements: unknown
		readOnly?: boolean
	}) {
		return await this.packageStorageSqlBatchAs(null, input)
	}

	async packageStorageDelete(input: {
		packageId: string
		key: string
		readOnly?: boolean
	}) {
		return await this.packageStorageDeleteAs(null, input)
	}

	async packageStorageClear(input: { packageId: string; readOnly?: boolean }) {
		return await this.packageStorageClearAs(null, input)
	}

	/**
	 * Bound `packageStorage()` call from the app wrapper's per-package
	 * binding (GHSA-5fv3). The bucket is the bound package's own; any
	 * `packageId` in `args` must match it.
	 */
	protected async packageStorageCallAs(
		boundPackageId: string,
		method: string,
		args: unknown,
		visitTicket?: string | null,
	) {
		const visit =
			this.ctx.props.preview?.target !== 'prod' &&
			visitTicket?.trim().startsWith(packageAppAnonymousVisitTicketPrefix)
				? null
				: await this.requireActingVisit(visitTicket)
		const packageAppVisitorUserId = visit?.visitor.userId ?? ''
		const payload = (
			args !== null && typeof args === 'object' && !Array.isArray(args)
				? args
				: {}
		) as Record<string, unknown>
		const packageId =
			typeof payload['packageId'] === 'string'
				? payload['packageId']
				: boundPackageId
		const input = { ...payload, packageId } as {
			packageId: string
			key: string
			value: unknown
			query: string
			params?: Array<unknown>
			statements?: unknown
			writable?: boolean
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		}
		input.packageAppVisitorUserId = packageAppVisitorUserId
		input.packageAppVisitorProfileId = visit?.credentialProfileId ?? undefined
		input.billedOrgId = visit?.billing?.orgId
		switch (method) {
			case 'packageStorageGet':
				return await this.packageStorageGetAs(boundPackageId, input)
			case 'packageStorageList':
				return await this.packageStorageListAs(boundPackageId, input)
			case 'packageStorageSql':
				return await this.packageStorageSqlAs(boundPackageId, input)
			case 'packageStorageSqlBatch':
				return await this.packageStorageSqlBatchAs(boundPackageId, input)
			case 'packageStorageSet':
				return await this.packageStorageSetAs(boundPackageId, input)
			case 'packageStorageDelete':
				return await this.packageStorageDeleteAs(boundPackageId, input)
			case 'packageStorageClear':
				return await this.packageStorageClearAs(boundPackageId, input)
			default:
				throw new Error('Unknown package storage operation.')
		}
	}

	protected async packageStorageGetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		// Provenance-granted package: buckets intentionally bypass the app
		// namespace lock on raw storage* (assertAppOwnedStorageId).
		const storageId = await this.resolveRuntimeStorageId(
			this.packageStorageBucketId(packageId, input),
		)
		const measurement = packageAppStorageTiming.getStore()
		const doStartedAt = measurement ? Date.now() : 0
		const { timing, ...result } = await this.getStorageRunner(
			storageId,
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		).getValue({
			key: input.key,
			...(measurement && { measureTiming: true }),
		})
		if (measurement && timing) {
			measurement.timing = {
				bridgeToDoMs: Math.max(0, timing.enteredAt - doStartedAt),
				doReadMs: timing.doReadMs,
			}
		}
		return result
	}

	protected async packageStorageListAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(
				this.packageStorageBucketId(packageId, input),
			),
			input.packageAppVisitorUserId,
			input.billedOrgId,
			input.packageAppVisitorProfileId,
		).listValues({
			prefix: input.prefix,
			pageSize: input.pageSize,
			startAfter: input.startAfter,
		})
	}

	protected async packageStorageSqlAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			query: string
			params?: Array<unknown>
			writable?: boolean
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		const readOnly = this.isPackageStorageReadOnly(packageId, input)
		if (readOnly) assertPackageStorageReadOnlySql(input.query)
		return await this.sqlQueryWithEntitlement({
			storageId: await this.resolveRuntimeStorageId(
				this.packageStorageBucketId(packageId, input),
			),
			query: input.query,
			params: input.params,
			writable: readOnly ? false : (input.writable ?? false),
			packageAppVisitorUserId: input.packageAppVisitorUserId,
			packageAppVisitorProfileId: input.packageAppVisitorProfileId,
			billedOrgId: input.billedOrgId,
		})
	}

	protected async packageStorageSqlBatchAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			statements?: unknown
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		const storageId = await this.resolveRuntimeStorageId(
			this.packageStorageBucketId(packageId, input),
		)
		return await writeStorageSqlBatchWithinEntitlement({
			env: this.env,
			userId: this.ctx.props.userId,
			email: this.ctx.props.email,
			cache: this.storageBytesEntitlementCache,
			storageId,
			statements: input.statements,
			runner: this.getStorageRunner(
				storageId,
				input.packageAppVisitorUserId,
				input.billedOrgId,
				input.packageAppVisitorProfileId,
			),
		})
	}

	protected async packageStorageSetAs(
		boundPackageId: string | null,
		input: {
			packageId: string
			key: string
			value: unknown
			readOnly?: boolean
			packageAppVisitorUserId?: string
			packageAppVisitorProfileId?: string
			billedOrgId?: OwnerId
		},
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.setValueWithEntitlement({
			storageId: await this.resolveRuntimeStorageId(
				this.packageStorageBucketId(packageId, input),
			),
			key: input.key,
			value: input.value,
			packageAppVisitorUserId: input.packageAppVisitorUserId,
			packageAppVisitorProfileId: input.packageAppVisitorProfileId,
			billedOrgId: input.billedOrgId,
		})
	}

	protected async packageStorageDeleteAs(
		boundPackageId: string | null,
		input: { packageId: string; key: string; readOnly?: boolean },
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(
				this.packageStorageBucketId(packageId, input),
			),
		).deleteValue({
			key: input.key,
		})
	}

	protected async packageStorageClearAs(
		boundPackageId: string | null,
		input: { packageId: string; readOnly?: boolean },
	) {
		const packageId = this.resolvePackageStorageOwner(
			input.packageId,
			boundPackageId,
		)
		this.assertPackageStorageWritable(packageId, input)
		return await this.getStorageRunner(
			await this.resolveRuntimeStorageId(
				this.packageStorageBucketId(packageId, input),
			),
		).clearStorage()
	}
}
