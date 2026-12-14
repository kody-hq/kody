import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	authorize,
	authorizePackageWrite,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { previewStoragePrefix } from '#worker/package-previews/runtime-identity.ts'
import {
	buildPackageStorageId,
	isPackageOwnedStorageId,
	packageIdFromCanonicalPackageStorageId,
	packageIdFromStorageId,
} from '#worker/storage-ids.ts'

function createStorageBucketAccessDeniedMessage(input: {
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
	if (storageId.startsWith(previewStoragePrefix)) {
		throw new McpCallerError(
			'Preview storage is not available through this capability.',
		)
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
 *
 * A saved package's bare id (UUID or custom) is refused: no surface writes that
 * bucket, so it would open empty and read like a schema problem instead of a
 * wrong id.
 */
export async function authorizePackageBucketAccess(input: {
	env: Env
	callerContext: McpCallerContext
	storageId: string
	permission: 'package:read' | 'package:write'
}) {
	const packageId = packageIdFromStorageId(input.storageId) ?? input.storageId
	const ownerId = requireMcpRequest(input.callerContext).org.id
	const saved = await getSavedPackageById(input.env.APP_DB, {
		userId: ownerId,
		packageId,
	})
	if (!saved) {
		if (packageIdFromCanonicalPackageStorageId(input.storageId)) {
			throw new McpCallerError(
				`Saved package for storage bucket "${input.storageId}" was not found.`,
			)
		}
		return
	}
	const authorizeCtx = {
		env: input.env,
		request: input.callerContext.request,
	}
	if (input.permission === 'package:read') {
		await authorize(authorizeCtx, 'package:read', packageResource(saved))
	} else {
		await authorizePackageWrite(authorizeCtx, saved)
	}
	if (input.storageId === packageId) {
		throw new McpCallerError(createBarePackageIdStorageMessage(input.storageId))
	}
}

function createBarePackageIdStorageMessage(packageId: string) {
	const storageId = buildPackageStorageId(packageId)
	return (
		`storage_id "${packageId}" is a bare package id. ` +
		`That package's packageStorage() bucket is "${storageId}"; pass storage_id: "${storageId}".`
	)
}
