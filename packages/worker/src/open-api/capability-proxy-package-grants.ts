// effect-edge: host tools and the Promise cache loader require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { AdditionalKodyTools } from '#mcp/runtime-helper-manifest.ts'
import { authorize, packageResource } from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import {
	createPackageStorageAccessDeniedMessage,
	createPackageStorageKodyTools,
} from '#worker/storage-runner.ts'
import { claimedPackageStamp } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { verifyLocalExecutePackageBinding } from '#worker/package-runtime/local-execute-package-binding.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { executionContextRunAccessReuseMs } from './execution-context-run-access.ts'

/**
 * Local-execute CapabilityProxy packageStorage / packageSecrets host tools.
 *
 * Cloud execute builds a bundler provenance grant set once per run. Local
 * execute has no sandbox graph on origin per hop, so the package graph signs
 * one binding per package it serves (`local-execute-package-binding.ts`) and
 * the local runtime shim sends that binding, never a bare package id. Each
 * call verifies the binding was minted for this org and actor, then checks the
 * package is in the org and the actor holds `package:execute` on it. The
 * result is still a `claimed` package stamp: packageSecrets also require
 * `secret:use` on the mounted secret (same as ad-hoc). Gateway /
 * authenticatedFetch / oauthClientCredentials / credential clients use the
 * same binding check.
 */

function isPackageSecretAvailabilityError(error: unknown) {
	return (
		error instanceof Error &&
		(error.message.startsWith('Secret "') ||
			error.message.startsWith('Package "'))
	)
}

const authorizeLocalExecutePackageId = Effect.fn(
	'open-api.authorizeLocalExecutePackageId',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	packageBinding: unknown
}) {
	const orgUserId = ownerIdFromCaller(input.callerContext)
	if (!orgUserId) {
		return yield* Effect.fail(
			new Error(
				'packageStorage / packageSecrets require an authenticated user.',
			),
		)
	}
	const authorizedPackageId = yield* authorizeLocalExecutePackageBinding({
		db: input.env.APP_DB,
		env: input.env,
		request: input.callerContext.request,
		orgUserId,
		packageBinding: input.packageBinding,
	})
	return {
		userId: orgUserId,
		packageId: authorizedPackageId,
		grantedPackageIds: new Set([authorizedPackageId]),
	}
})

function readPackageBindingFromArgs(args: unknown) {
	if (args == null || typeof args !== 'object' || Array.isArray(args)) {
		return { binding: '', rest: {} as Record<string, unknown> }
	}
	const { packageId, ...rest } = args as Record<string, unknown>
	return {
		binding: typeof packageId === 'string' ? packageId.trim() : '',
		rest,
	}
}

function readPackageSecretCall(args: unknown) {
	const { binding, rest } = readPackageBindingFromArgs(args)
	const alias = 'alias' in rest ? String(rest.alias ?? '').trim() : ''
	return { alias, binding }
}

/**
 * Confirm the stamped package lives in the bound org and the acting person
 * holds `package:execute` on it. Org ownership alone is not enough: a member
 * with execute on package A must not stamp package B to skip ad-hoc
 * credential Use checks.
 */
export const authorizeLocalExecuteOwnedPackageId = Effect.fn(
	'open-api.authorizeLocalExecuteOwnedPackageId',
)(function* (input: {
	db: D1Database
	env: Env
	request: RequestContext | null
	orgUserId: string
	packageId: string
}) {
	const owned = yield* legacy('open-api.getSavedPackageById', () =>
		getSavedPackageById(input.db, {
			userId: input.orgUserId,
			packageId: input.packageId,
		}),
	)
	if (!owned) {
		return yield* Effect.fail(
			new Error(createPackageStorageAccessDeniedMessage(input.packageId)),
		)
	}
	yield* legacy('open-api.authorize', () =>
		authorize(
			{ env: input.env, request: input.request },
			'package:execute',
			packageResource({
				id: input.packageId,
				userId: input.orgUserId,
				label: owned.name || owned.kodyId,
			}),
		),
	)
	return input.packageId
})

/**
 * Verify a local package binding (signed by the package graph for this org
 * and actor), then run the `package:execute` check above on the package it
 * names. A bare package id fails, so sandbox code cannot claim a package
 * identity by naming it.
 */
/**
 * `package:execute` grants an execution-context run already passed, reused for
 * {@link executionContextRunAccessReuseMs} like the run's own access check.
 * Failures are never reused; the binding signature is still verified per call.
 */
const runPackageExecuteGrants = new PromiseLruCache<string>({
	ttlMs: executionContextRunAccessReuseMs,
	limit: 512,
})

export const authorizeLocalExecutePackageBinding = Effect.fn(
	'open-api.authorizeLocalExecutePackageBinding',
)(function* (input: {
	db: D1Database
	env: Env
	request: RequestContext | null
	orgUserId: string
	packageBinding: unknown
}) {
	const packageId = yield* legacy(
		'open-api.verifyLocalExecutePackageBinding',
		() =>
			verifyLocalExecutePackageBinding({
				env: input.env,
				token: input.packageBinding,
				subject: {
					org: input.orgUserId,
					actor: input.request?.actor?.userId ?? null,
				},
			}),
	)
	const authorizeOwned = () =>
		authorizeLocalExecuteOwnedPackageId({
			db: input.db,
			env: input.env,
			request: input.request,
			orgUserId: input.orgUserId,
			packageId,
		})
	if (input.request?.credential.kind !== 'execution-context-run') {
		return yield* authorizeOwned()
	}
	// The whole request context is in the key, so only the same run, actor,
	// org, membership, profile, and scopes reuse a grant.
	return yield* legacy('open-api.runPackageExecuteGrants', () =>
		runPackageExecuteGrants.getOrCreate({
			cacheKey: JSON.stringify([input.orgUserId, packageId, input.request]),
			create: () => runEdge(authorizeOwned()),
		}),
	)
})

export const createCapabilityProxyPackageHostTools = Effect.fn(
	'open-api.createCapabilityProxyPackageHostTools',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
}): Effect.fn.Return<AdditionalKodyTools, unknown> {
	const orgUserId = ownerIdFromCaller(input.callerContext)
	if (!orgUserId) return {}

	const storageToolsByPackageId = new Map<
		string,
		{
			tools: ReturnType<typeof createPackageStorageKodyTools>
			grantedPackageIds: ReadonlySet<string>
		}
	>()

	const storageToolsFor = Effect.fn('open-api.storageToolsFor')(function* (
		packageBinding: string,
	) {
		const authorized = yield* authorizeLocalExecutePackageId({
			env: input.env,
			callerContext: input.callerContext,
			packageBinding,
		})
		let entry = storageToolsByPackageId.get(authorized.packageId)
		if (!entry) {
			entry = {
				tools: createPackageStorageKodyTools({
					env: input.env,
					userId: authorized.userId,
					email: entitlementEmailForOwner(
						input.callerContext,
						authorized.userId,
					),
					grantedPackageIds: authorized.grantedPackageIds,
					// The verified binding is the calling package, so its bucket
					// passes the owner-only check (same as a hosted bound call).
					runPackageId: authorized.packageId,
				}),
				grantedPackageIds: authorized.grantedPackageIds,
			}
			storageToolsByPackageId.set(authorized.packageId, entry)
		}
		return entry
	})

	const resolveSecretAuthority = Effect.fn('open-api.resolveSecretAuthority')(
		function* (packageBinding: string | null) {
			if (!packageBinding) {
				return yield* Effect.fail(
					new Error(
						'Package secret access requires a matching server-side package runtime context.',
					),
				)
			}
			return yield* authorizeLocalExecutePackageId({
				env: input.env,
				callerContext: input.callerContext,
				packageBinding,
			})
		},
	)

	const resolveClaimedMount = (inputMount: {
		packageId: string
		alias: string
		access?: 'presence' | 'value'
	}) =>
		legacy('open-api.resolveCredential', () =>
			resolveCredential({
				env: input.env,
				orgId: orgUserId,
				actor: input.callerContext.request,
				packageStamp: claimedPackageStamp(inputMount.packageId),
				baseUrl: input.callerContext.baseUrl,
				credential: {
					use: 'package-secret-mount',
					alias: inputMount.alias,
					callerContext: input.callerContext,
					...(inputMount.access ? { access: inputMount.access } : {}),
				},
			}),
		)

	const packageSecretTools = {
		get: (alias: string, requestedPackageId: string | null) =>
			Effect.gen(function* () {
				const authorized = yield* resolveSecretAuthority(
					requestedPackageId ?? null,
				)
				return (yield* resolveClaimedMount({
					packageId: authorized.packageId,
					alias,
				})).ref
			}),
		has: (alias: string, requestedPackageId: string | null) =>
			Effect.gen(function* () {
				const authorized = yield* resolveSecretAuthority(
					requestedPackageId ?? null,
				)
				const mount = yield* resolveClaimedMount({
					packageId: authorized.packageId,
					alias,
					access: 'presence',
				}).pipe(Effect.result)
				if (Result.isSuccess(mount)) return true
				if (isPackageSecretAvailabilityError(mount.failure)) return false
				return yield* Effect.fail(mount.failure)
			}),
	}

	// The storage tools read `packageId` from args and check it against the
	// granted set, so hand them the verified id in place of the binding.
	const storageCall = Effect.fn('open-api.storageCall')(function* (
		name:
			| 'packageStorageGet'
			| 'packageStorageList'
			| 'packageStorageSql'
			| 'packageStorageSet'
			| 'packageStorageDelete'
			| 'packageStorageClear',
		args: unknown,
	) {
		const { binding, rest } = readPackageBindingFromArgs(args)
		const entry = yield* storageToolsFor(binding)
		const authorizedPackageId = [...entry.grantedPackageIds][0]!
		const tool = entry.tools[name]
		if (!tool) {
			return yield* Effect.fail(
				new Error(`${name} is not available in this context.`),
			)
		}
		return yield* legacy<unknown>('open-api.packageStorageTool', () =>
			tool({ ...rest, packageId: authorizedPackageId }),
		)
	})

	return {
		packageStorageGet: (args: unknown) =>
			runEdge(storageCall('packageStorageGet', args)),
		packageStorageList: (args: unknown) =>
			runEdge(storageCall('packageStorageList', args)),
		packageStorageSql: (args: unknown) =>
			runEdge(storageCall('packageStorageSql', args)),
		packageStorageSet: (args: unknown) =>
			runEdge(storageCall('packageStorageSet', args)),
		packageStorageDelete: (args: unknown) =>
			runEdge(storageCall('packageStorageDelete', args)),
		packageStorageClear: (args: unknown) =>
			runEdge(storageCall('packageStorageClear', args)),
		packageSecretGet: (args: unknown) =>
			runEdge(
				Effect.gen(function* () {
					const { alias, binding } = readPackageSecretCall(args)
					return {
						value: yield* packageSecretTools.get(alias, binding || null),
					}
				}),
			),
		packageSecretHas: (args: unknown) =>
			runEdge(
				Effect.gen(function* () {
					const { alias, binding } = readPackageSecretCall(args)
					return {
						has: yield* packageSecretTools.has(alias, binding || null),
					}
				}),
			),
	}
})
