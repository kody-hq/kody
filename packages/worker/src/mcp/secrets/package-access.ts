import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { McpCallerError } from '#mcp/caller-error.ts'

import { getOrgById } from '#worker/orgs/repo.ts'
import {
	buildSecretPackageApprovalUrl,
	buildSecretPackageBulkApprovalUrlIfNeeded,
	secretPageOrgSlugFromCaller,
} from './package-approval-url.ts'
import {
	createPackageSecretAccessDeniedBatchMessage,
	createPackageSecretAccessDeniedMessage,
	createUnboundLockedSecretUseMessage,
} from './errors.ts'
import { findSecret, type FoundSecret } from './service.ts'
import type { SecretScope } from './types.ts'
import type { StorageContext } from '#mcp/storage.ts'
import {
	getBoundSandboxCallIntrinsics,
	getUnboundSandboxCall,
	resolveCallerSecretAuthority,
} from './secret-authority.ts'
import { getCommunityForkByForkedPackageId } from '#worker/community/repo.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	loadPackageManifestBySourceId,
	type LoadedPackageManifest,
} from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	isAllowedPackagesSafetyWindowActive,
	allowDuringAllowedPackagesSafetyWindow,
} from '#worker/credentials/allowed-packages-safety-window.ts'
import {
	scheduleAllowedPackagesWouldBlock,
	type AllowedPackagesWouldBlockAccessKind,
} from '#worker/credentials/allowed-packages-would-block.ts'
import {
	scheduleChangedIntrinsicsUse,
	scheduleUnboundUseRefusal,
} from '#worker/credentials/attribution-log.ts'

type SecretMountDefinition = {
	name: string
	scope?: SecretScope
}

/**
 * Package secret mount/approval failures the caller can clear (approve the
 * package, declare a mount, create the secret). Subclass McpCallerError so
 * MCP observability keeps them off Sentry — they are policy denials, not
 * platform defects.
 */
export class PackageSecretMountError extends McpCallerError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'PackageSecretMountError'
	}
}
export class PackageSecretMissingError extends McpCallerError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'PackageSecretMissingError'
	}
}
export class PackageSecretAccessDeniedError extends McpCallerError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'PackageSecretAccessDeniedError'
	}
}

export function isPackageSecretAccessUnavailableError(error: unknown) {
	return (
		error instanceof PackageSecretMountError ||
		error instanceof PackageSecretMissingError ||
		error instanceof PackageSecretAccessDeniedError
	)
}

/**
 * Concurrent package-access checks for the same (user, package) while
 * fetch-gateway resolves N secrets share one D1 load (KODY-9K). Cleared when
 * the promise settles so a later adopt/unadopt still re-reads.
 */
const inflightImplicitUserSecretAccess =
	createPromiseLruCacheByBinding<AllowedPackagesWouldBlockAccessKind | null>({
		retainSettled: false,
	})

/**
 * Self-authored packages (no `community_forks` row) and adopted community
 * forks may read/use user secrets without an explicit `allowed_packages`
 * grant, but only while that secret's list is empty. A non-empty list is
 * enforced for every package (issue #4129); callers check the list first. Missing packages and unadopted forks do not. Host allowlists are
 * a separate gate and are never implied by this check.
 */
export const packageHasImplicitUserSecretReadAccess = Effect.fn(
	'secrets-package-access.packageHasImplicitUserSecretReadAccess',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId: string
}) {
	return (yield* implicitUserSecretReadAccessKind(input)) !== null
})

/**
 * Same check as `packageHasImplicitUserSecretReadAccess`, but says why access
 * is implied (`self_authored` or `adopted`), or null when it is not.
 */
export const implicitUserSecretReadAccessKind = Effect.fn(
	'secrets-package-access.implicitUserSecretReadAccessKind',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId: string
}) {
	const db = input.env.APP_DB
	const cacheKey = `${input.userId}\0${input.packageId}`
	return yield* legacy(
		'secrets-package-access.inflightImplicitUserSecretAccess',
		() =>
			inflightImplicitUserSecretAccess.for(db).getOrCreate({
				cacheKey,
				create: () => runEdge(loadImplicitUserSecretReadAccess(input)),
			}),
	)
})

const loadImplicitUserSecretReadAccess = Effect.fn(
	'secrets-package-access.loadImplicitUserSecretReadAccess',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageId: string
}) {
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId: input.packageId,
			}),
	)
	if (!savedPackage) return null
	return yield* savedPackageImplicitUserSecretReadAccessKind({
		db: input.env.APP_DB,
		userId: input.userId,
		savedPackage,
	})
})

export const savedPackageImplicitUserSecretReadAccessKind = Effect.fn(
	'secrets-package-access.savedPackageImplicitUserSecretReadAccessKind',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	savedPackage: SavedPackageRecord
}) {
	const communityFork = yield* legacy(
		'community.getCommunityForkByForkedPackageId',
		() =>
			getCommunityForkByForkedPackageId(input.db, {
				forkerUserId: input.userId,
				forkedPackageId: input.savedPackage.id,
			}),
	)
	if (!communityFork) return 'self_authored' as const
	return communityFork.adoptedAt ? ('adopted' as const) : null
})

const savedPackageHasImplicitUserSecretReadAccess = Effect.fn(
	'secrets-package-access.savedPackageHasImplicitUserSecretReadAccess',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	savedPackage: SavedPackageRecord
}) {
	return (yield* savedPackageImplicitUserSecretReadAccessKind(input)) !== null
})

export const resolveSecretPageOrgSlug = Effect.fn(
	'secrets-package-access.resolveSecretPageOrgSlug',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	orgSlug?: string | null
	caller?: Parameters<typeof secretPageOrgSlugFromCaller>[0]
}) {
	const fromOrg = yield* legacy('orgs.getOrgById', () =>
		getOrgById(input.db, input.userId),
	).pipe(
		Effect.map((org) => org?.slug?.trim() || null),
		// Test doubles that do not model orgs keep the provided or username slug.
		Effect.catch(() => Effect.succeed(null as string | null)),
	)
	if (fromOrg) return fromOrg
	const provided = input.orgSlug?.trim()
	if (provided) return provided
	if (input.caller) {
		const fromCaller = secretPageOrgSlugFromCaller(input.caller)
		if (fromCaller) return fromCaller
	}
	return input.caller?.user?.username?.trim() || null
})

const maxLockedPackageNamesInError = 10

/** Names of the packages a credential is locked to, keyed by package id. */
const lockedPackageNames = Effect.fn(
	'secrets-package-access.lockedPackageNames',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	packageIds: ReadonlyArray<string>
}) {
	const names = new Map<string, string>()
	for (const packageId of input.packageIds.slice(
		0,
		maxLockedPackageNamesInError,
	)) {
		const saved = yield* legacy('package-registry.getSavedPackageById', () =>
			getSavedPackageById(input.db, {
				userId: input.userId,
				packageId,
			}),
		).pipe(
			// The refusal stands without the name.
			Effect.catch(() => Effect.succeed(null)),
		)
		if (saved?.kodyId) names.set(packageId, saved.kodyId)
	}
	return names
})

/**
 * The run's own package for the attribution log. The storage context is
 * stamped with the bound package on bound calls, so prefer the run context.
 */
function runPackageIdForLog(input: {
	runContextPackageId?: string | null
	storageContext?: { packageId?: string | null } | null
}) {
	if (input.runContextPackageId !== undefined) {
		return input.runContextPackageId?.trim() || null
	}
	return input.storageContext?.packageId?.trim() || null
}

/**
 * Nested personal-secret rule (GHSA-5fv3): when the call-site authority is not
 * the run's own package, allow a user-scoped secret only if (1) allowed_packages
 * already listed the authority (handled above), or (2) the authority has
 * implicit read (self-authored or adopted), the run itself could use the
 * secret, and the secret is not locked to some other package.
 */
export const assertPackageCanAccessResolvedSecret = Effect.fn(
	'secrets-package-access.assertPackageCanAccessResolvedSecret',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	baseUrl: string
	orgSlug?: string | null
	userId: OwnerId
	storageContext:
		| {
				sessionId?: string | null
				appId?: string | null
				packageId?: string | null
				storageId?: string | null
		  }
		| null
		| undefined
	secretName: string
	resolved: FoundSecret
	/** Default `'use'` (read/resolve). `'mutate'` always requires allowed_packages. */
	intent?: 'use' | 'mutate'
	/**
	 * Stamp / call-site package id. When omitted, the bundler-run ALS or
	 * `storageContext.packageId` (the run) is used.
	 */
	authorityPackageId?: string | null
	/**
	 * The run's own package id (null = ad hoc execute with no package).
	 * Required to apply the nested personal-secret rule; omit only on
	 * host paths that are never nested package code.
	 */
	runContextPackageId?: string | null
}) {
	const { authorityPackageId: packageId } = resolveCallerSecretAuthority({
		storageContext: input.storageContext,
		authorityPackageId: input.authorityPackageId,
	})
	// A locked credential is only usable by the code of a package on its list.
	// A call over a channel shared by every module in the run cannot be
	// attributed to one package's code, so it is refused whatever the run
	// package is.
	const unboundCall = getUnboundSandboxCall()
	if (
		unboundCall &&
		input.resolved.scope === 'user' &&
		input.resolved.allowedPackages.length > 0
	) {
		const runPackageId = runPackageIdForLog(input)
		const allowed = input.resolved.allowedPackages
		const inRun = new Set(
			[runPackageId, ...(unboundCall.loadedPackageIds ?? [])].filter(Boolean),
		)
		const listedPackageIdInRun = allowed.find((id) => inRun.has(id)) ?? null
		const credentialId = input.resolved.credentialId?.trim()
		if (credentialId) {
			scheduleUnboundUseRefusal({
				env: input.env,
				refusal: {
					ownerId: String(input.userId),
					credentialId,
					credentialName: input.secretName,
					surface: unboundCall.surface,
					pattern: unboundCall.pattern,
					runPackageId,
					listedPackageIdInRun,
				},
			})
		}
		const names = yield* lockedPackageNames({
			db: input.env.APP_DB,
			userId: input.userId,
			packageIds: allowed,
		})
		return yield* Effect.fail(
			new PackageSecretAccessDeniedError(
				createUnboundLockedSecretUseMessage({
					secretName: input.secretName,
					lockedPackageNames: [...names.values()],
					listedPackageNameInRun: listedPackageIdInRun
						? (names.get(listedPackageIdInRun) ?? null)
						: null,
				}),
			),
		)
	}
	if (!packageId || input.resolved.scope !== 'user') return
	if (input.resolved.allowedPackages.includes(packageId)) {
		const boundIntrinsics = getBoundSandboxCallIntrinsics()
		const credentialId = input.resolved.credentialId?.trim()
		if (boundIntrinsics && credentialId) {
			scheduleChangedIntrinsicsUse({
				env: input.env,
				use: {
					ownerId: String(input.userId),
					credentialId,
					credentialName: input.secretName,
					surface: boundIntrinsics.surface,
					runPackageId: runPackageIdForLog(input),
					boundPackageId: boundIntrinsics.packageId,
					changedIntrinsics: boundIntrinsics.changedIntrinsics,
				},
			})
		}
		return
	}

	const intent = input.intent ?? 'use'
	const runContext =
		input.runContextPackageId === undefined
			? undefined
			: input.runContextPackageId?.trim() || null
	const nested = runContext !== undefined && packageId !== runContext
	// Route non-nested `use` through the shared in-flight map so multi-secret
	// fetch auth shares one package + fork load (KODY-9K). Missing packages
	// still fall through to the explicit not-found error below. Nested use
	// must apply the GHSA-5fv3 hybrid rule below, so it never short-circuits.
	let savedPackage: SavedPackageRecord | null = null
	if (intent === 'use' && !nested) {
		const implicitKind = yield* implicitUserSecretReadAccessKind({
			env: input.env,
			userId: input.userId,
			packageId,
		})
		if (implicitKind && input.resolved.allowedPackages.length === 0) return
		if (implicitKind) {
			// A non-empty list is enforced for self-authored and adopted
			// packages too (#4129). Keep the deduped marker (now a refusal or a
			// safety-window allow) off the hot path; it never logs values.
			const credentialId = input.resolved.credentialId?.trim()
			if (credentialId) {
				scheduleAllowedPackagesWouldBlock({
					env: input.env,
					marker: {
						ownerId: String(input.userId),
						credentialId,
						packageId,
						accessKind: implicitKind,
					},
				})
				if (
					yield* legacy(
						'credentials.allowDuringAllowedPackagesSafetyWindow',
						() =>
							allowDuringAllowedPackagesSafetyWindow({
								env: input.env,
								ownerId: String(input.userId),
								credentialId,
								packageId,
								accessKind: implicitKind,
							}),
					)
				) {
					return
				}
			}
		}
	}

	savedPackage ??= yield* legacy('package-registry.getSavedPackageById', () =>
		getSavedPackageById(input.env.APP_DB, {
			userId: input.userId,
			packageId,
		}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new PackageSecretAccessDeniedError(
				`Package "${packageId}" was not found for secret access.`,
			),
		)
	}
	if (intent === 'use' && nested) {
		const authorityImplicit = yield* packageHasImplicitUserSecretReadAccess({
			env: input.env,
			userId: input.userId,
			packageId,
		})
		const lockedToOther = input.resolved.allowedPackages.length > 0
		const runCanUse = Effect.gen(function* () {
			if (runContext === null) return true
			if (input.resolved.allowedPackages.includes(runContext)) return true
			return yield* packageHasImplicitUserSecretReadAccess({
				env: input.env,
				userId: input.userId,
				packageId: runContext,
			})
		})
		if (authorityImplicit && !lockedToOther && (yield* runCanUse)) {
			return
		}
	}

	const orgSlug = yield* resolveSecretPageOrgSlug({
		db: input.env.APP_DB,
		userId: input.userId,
		orgSlug: input.orgSlug,
	})
	const approvalUrl = orgSlug
		? buildSecretPackageApprovalUrl({
				baseUrl: input.baseUrl,
				orgSlug,
				name: input.secretName,
				scope: 'user',
				packageId: savedPackage.id,
				kodyId: savedPackage.kodyId,
				storageContext: {
					sessionId: input.storageContext?.sessionId ?? null,
					appId: input.storageContext?.appId ?? null,
					packageId,
					storageId: input.storageContext?.storageId ?? null,
				},
			})
		: null
	return yield* Effect.fail(
		new PackageSecretAccessDeniedError(
			createPackageSecretAccessDeniedMessage({
				secretName: input.secretName,
				packageName: savedPackage.kodyId,
				approvalUrl,
				notOnAllowedList: input.resolved.allowedPackages.length > 0,
			}),
		),
	)
})

/**
 * Fail-closed authorization check for secret writes. Call this before any
 * provider token request that may rotate refresh tokens so a later permission
 * denial cannot strand the integration. Writes from package code always
 * require an `allowed_packages` grant.
 */
export const assertCanSetSecrets = Effect.fn(
	'secrets-package-access.assertCanSetSecrets',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	userId: OwnerId
	baseUrl: string
	orgSlug?: string | null
	secrets: Array<{
		name: string
		scope: SecretScope
	}>
	storageContext?: StorageContext | null
}) {
	if (input.secrets.length === 0) {
		return yield* Effect.fail(new Error('At least one secret is required.'))
	}
	const storageContext: StorageContext | null = input.storageContext
		? {
				sessionId: input.storageContext.sessionId ?? null,
				appId: input.storageContext.appId ?? null,
				packageId: input.storageContext.packageId ?? null,
				storageId: input.storageContext.storageId ?? null,
			}
		: null
	const { authorityPackageId, storageContext: authorityStorageContext } =
		resolveCallerSecretAuthority({ storageContext })
	for (const secret of input.secrets) {
		const name = secret.name.trim()
		if (!name) {
			return yield* Effect.fail(new Error('Secret name is required.'))
		}
		if (secret.scope === 'user' && authorityPackageId) {
			const resolved = yield* findSecret({
				env: input.env,
				userId: input.userId,
				name,
				scope: 'user',
				storageContext: authorityStorageContext,
			})
			if (!resolved.found) {
				return yield* Effect.fail(
					new McpCallerError(
						'Package runtimes cannot create user-scoped secrets. Create the secret from the account page and approve the package first.',
					),
				)
			}
			yield* assertPackageCanAccessResolvedSecret({
				env: input.env,
				baseUrl: input.baseUrl,
				orgSlug: input.orgSlug,
				userId: input.userId,
				storageContext: authorityStorageContext,
				authorityPackageId,
				secretName: name,
				resolved,
				intent: 'mutate',
			})
		}
	}
})

export const loadPackageSecretMounts = Effect.fn(
	'secrets-package-access.loadPackageSecretMounts',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	packageId: string
}) {
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId: input.packageId,
			}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new Error(`Saved package "${input.packageId}" was not found.`),
		)
	}
	const loaded = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId: savedPackage.sourceId,
			}),
	)
	return {
		savedPackage: {
			id: savedPackage.id,
			kodyId: savedPackage.kodyId,
			name: savedPackage.name,
			sourceId: savedPackage.sourceId,
		},
		manifest: loaded.manifest satisfies LoadedPackageManifest['manifest'],
		mounts: (loaded.manifest.kody.secretMounts ?? {}) as Record<
			string,
			SecretMountDefinition
		>,
	}
})

export const findMissingPackageApprovals = Effect.fn(
	'secrets-package-access.findMissingPackageApprovals',
)(function* (input: {
	env: Env
	baseUrl: string
	orgSlug?: string | null
	userId: OwnerId
	packageId: string
	mounts: Record<string, SecretMountDefinition>
	storageContext: McpCallerContext['storageContext']
}) {
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.userId,
				packageId: input.packageId,
			}),
	)
	if (!savedPackage) {
		return yield* Effect.fail(
			new Error(`Saved package "${input.packageId}" was not found.`),
		)
	}
	const implicit = yield* savedPackageHasImplicitUserSecretReadAccess({
		db: input.env.APP_DB,
		userId: input.userId,
		savedPackage,
	})
	// Self-authored and adopted packages only need approval on a non-empty
	// list, and not while the #4129 safety window allows them anyway.
	const implicitCoversNonEmptyLists =
		implicit &&
		(yield* legacy('credentials.isAllowedPackagesSafetyWindowActive', () =>
			isAllowedPackagesSafetyWindowActive({ db: input.env.APP_DB }),
		))

	const storageContext = {
		sessionId: input.storageContext?.sessionId ?? null,
		appId: input.storageContext?.appId ?? null,
		packageId: input.storageContext?.packageId ?? null,
		storageId: input.storageContext?.storageId ?? null,
	}
	const orgSlug = yield* resolveSecretPageOrgSlug({
		db: input.env.APP_DB,
		userId: input.userId,
		orgSlug: input.orgSlug,
	})
	const entries = yield* Effect.forEach(
		Object.values(input.mounts),
		(mount) =>
			Effect.gen(function* () {
				const resolved = yield* findSecret({
					env: input.env,
					userId: input.userId,
					name: mount.name,
					scope: mount.scope,
					storageContext,
				})
				if (!resolved.found) return null
				if (resolved.scope !== 'user') return null
				if (resolved.allowedPackages.includes(savedPackage.id)) {
					return null
				}
				if (
					implicit &&
					(resolved.allowedPackages.length === 0 || implicitCoversNonEmptyLists)
				) {
					return null
				}
				return {
					secretName: mount.name,
					packageId: savedPackage.id,
					kodyId: savedPackage.kodyId,
					approvalUrl: orgSlug
						? buildSecretPackageApprovalUrl({
								baseUrl: input.baseUrl,
								orgSlug,
								name: mount.name,
								scope: resolved.scope ?? mount.scope ?? 'user',
								packageId: savedPackage.id,
								kodyId: savedPackage.kodyId,
								storageContext,
							})
						: '',
				}
			}),
		{ concurrency: 'unbounded' },
	)
	return entries.filter((entry) => entry != null)
})

function orgSlugFromSecretPageUrl(url: string) {
	const parsed = URL.parse(url)
	if (!parsed) return null
	const match = /^\/@([^/]+)\/-\/secrets(?:\/|$)/.exec(parsed.pathname)
	return match?.[1] ?? null
}

export function buildPackageApprovalErrorForMounts(input: {
	entries: Array<{
		secretName: string
		packageId: string
		kodyId: string
		approvalUrl: string
	}>
	baseUrl?: string
	orgSlug?: string | null
}) {
	if (input.entries.length === 0) {
		return null
	}
	if (input.entries.length === 1) {
		const only = input.entries[0]
		if (!only) return null
		return createPackageSecretAccessDeniedMessage({
			secretName: only.secretName,
			packageName: only.kodyId,
			approvalUrl: only.approvalUrl,
		})
	}
	const packageIds = new Set(input.entries.map((entry) => entry.packageId))
	const first = input.entries[0]
	const baseUrl =
		input.baseUrl ??
		(first ? (URL.parse(first.approvalUrl)?.origin ?? null) : null)
	const orgSlug =
		input.orgSlug?.trim() ||
		(first ? orgSlugFromSecretPageUrl(first.approvalUrl) : null)
	const bulkApprovalUrl =
		packageIds.size === 1 && first && baseUrl && orgSlug
			? buildSecretPackageBulkApprovalUrlIfNeeded({
					baseUrl,
					orgSlug,
					packageId: first.packageId,
					kodyId: first.kodyId,
					names: input.entries.map((entry) => entry.secretName),
				})
			: null
	return createPackageSecretAccessDeniedBatchMessage(
		input.entries.map((entry) => ({
			secretName: entry.secretName,
			packageId: entry.packageId,
			kodyId: entry.kodyId,
			packageName: entry.kodyId,
			approvalUrl: entry.approvalUrl,
		})),
		{ bulkApprovalUrl },
	)
}
