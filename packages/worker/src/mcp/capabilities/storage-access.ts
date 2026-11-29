import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	authorize,
	authorizePackageWrite,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	isPackageOwnedStorageId,
	packageIdFromCanonicalPackageStorageId,
	packageIdFromStorageId,
} from '#worker/storage-ids.ts'

export function createStorageBucketAccessDeniedMessage(input: {
	capabilityName: string
	packageId: string
	storageId: string
}) {
	return (
		`${input.capabilityName} cannot use storage bucket "${input.storageId}" from package "${input.packageId}". ` +
		'Package runtimes reach only their own buckets by id: the package bucket, its app facet buckets, and its package job buckets. ' +
		"Another package's bucket is reachable only through packageStorage(), which is gated by bundler-recorded provenance grants."
	)
}

/**
 * Authorize a caller-supplied durable storage id for one capability call.
 *
 * StorageRunner buckets are keyed on (userId, storageId), so scoping by the
 * authenticated user alone lets a caller name every bucket in the account.
 * Package runtimes execute untrusted community code, so when the caller runs
 * as a package the requested bucket must belong to that package — the same
 * boundary `packageStorage()` and the package-app storage bridge enforce.
 * User-driven callers (chat, MCP clients, `execute` outside a package) keep
 * account-scoped access to their own buckets.
 *
 * A package caller may also name the bucket the host already bound for this run
 * (`storageContext.storageId`) even when that id is not package-shaped, so a job
 * a package created keeps reaching the bucket its own run writes.
 *
 * The id is returned verbatim: durable object names come from the raw string, so
 * normalizing here would silently retarget a bucket whose id carries whitespace.
 */
export function authorizeCapabilityStorageId(input: {
	callerContext: McpCallerContext
	capabilityName: string
	storageId: string
}) {
	const storageId = input.storageId
	if (!storageId.trim()) {
		throw new McpCallerError('storage id must be a non-empty string.')
	}
	const packageId = input.callerContext.storageContext?.packageId
	if (!packageId?.trim()) return storageId
	if (storageId === input.callerContext.storageContext?.storageId) {
		return storageId
	}
	if (isPackageOwnedStorageId({ packageId, storageId })) return storageId
	throw new McpCallerError(
		createStorageBucketAccessDeniedMessage({
			capabilityName: input.capabilityName,
			packageId,
			storageId,
		}),
	)
}

/**
 * Per-package ACL for account-scoped storage capabilities once
 * `authorizeCapabilityStorageId` has accepted the id.
 *
 * Exact `package:<id>` buckets require a live saved-package row (and the named
 * permission on it). Plain UUID / facet / package-job forms still use
 * `packageIdFromStorageId` as a best-effort mapper: when a row exists, check
 * the permission; when it does not, leave the bucket reachable so non-package
 * UUID buckets keep working.
 */
export const authorizePackageBucketAccess = Effect.fn(
	'storage-access.authorizePackageBucketAccess',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	storageId: string
	permission: 'package:read' | 'package:write'
}) {
	const packageId = packageIdFromStorageId(input.storageId)
	if (!packageId) return undefined
	const ownerId = ownerIdFromCaller(input.callerContext)
	const saved = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(input.env.APP_DB, {
			userId: ownerId,
			packageId,
		}),
	)
	if (!saved) {
		if (packageIdFromCanonicalPackageStorageId(input.storageId)) {
			return yield* Effect.fail(
				new McpCallerError(
					`Saved package for storage bucket "${input.storageId}" was not found.`,
				),
			)
		}
		return undefined
	}
	const authorizeCtx = {
		env: input.env,
		request: input.callerContext.request,
	}
	if (input.permission === 'package:read') {
		yield* legacy('authorize', () =>
			authorize(authorizeCtx, 'package:read', packageResource(saved)),
		)
		return undefined
	}
	yield* legacy('authorizePackageWrite', () =>
		authorizePackageWrite(authorizeCtx, saved),
	)
})
