import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	normalizePackageNameInput,
	packageIdLookupDescription,
	packageKodyIdOptionalInput,
} from '#worker/package-registry/package-name.ts'
import {
	getSavedPackageById,
	resolveSavedPackageRef,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { z } from 'zod'

export const packageIdentityInputShape = {
	package_id: z.string().min(1).optional().describe(packageIdLookupDescription),
	kody_id: packageKodyIdOptionalInput(),
}

export type PackageIdentity = {
	package_id?: string
	kody_id?: string
}

export const packageIdentityCountMessage =
	'Provide exactly one of `package_id` or the package name leaf.'

export function requireExactlyOnePackageIdentity(args: PackageIdentity) {
	const count =
		(args.package_id !== undefined ? 1 : 0) +
		(args.kody_id !== undefined ? 1 : 0)
	if (count !== 1) {
		throw new McpCallerError(packageIdentityCountMessage)
	}
}

export function normalizeRequestedKodyId(input: {
	kodyId: string | undefined
	ownerScope: string
}) {
	const { kodyId } = input
	if (kodyId === undefined) return undefined
	const normalized = Result.try({
		try: () =>
			normalizePackageNameInput({
				value: kodyId,
				ownerScope: input.ownerScope,
				action: 'resolve',
			}),
		catch: (error) => error,
	})
	if (normalized._tag === 'Failure') {
		throw new McpCallerError(getErrorMessage(normalized.failure), {
			cause: normalized.failure,
		})
	}
	return normalized.success
}

export const findOwnedSavedPackage = Effect.fn(
	'owned-package-lookup.findOwnedSavedPackage',
)(function* (input: {
	db: D1Database
	userId: string
	ownerScope: string
	args: PackageIdentity
}): Effect.fn.Return<
	{
		savedPackage: SavedPackageRecord | null
		requestedKodyId: string | undefined
	},
	unknown
> {
	const requestedKodyId = normalizeRequestedKodyId({
		kodyId: input.args.kody_id,
		ownerScope: input.ownerScope,
	})
	const { package_id } = input.args
	const savedPackage =
		package_id !== undefined
			? yield* legacy('getSavedPackageById', () =>
					getSavedPackageById(input.db, {
						userId: input.userId,
						packageId: package_id,
					}),
				)
			: yield* legacy('resolveSavedPackageRef', () =>
					resolveSavedPackageRef(input.db, {
						userId: input.userId,
						ref: requestedKodyId ?? '',
						match: 'slug',
					}),
				)
	return { savedPackage, requestedKodyId }
})
