import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listSecrets } from '#mcp/secrets/service.ts'
import {
	inspectSecretProviderPackageGrant,
	listAccountSecretProviderGrants,
	listBoundSecretProviders,
} from '#mcp/secrets/secret-providers/service.ts'
import { tryCanonicalizeProviderRef } from '#mcp/secrets/secret-providers/canonicalize.ts'
import { SecretProviderError } from '#mcp/secrets/secret-providers/errors.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import type { AccountSecretProvidersLoaderData } from '#universal/loader-data.ts'

export const loadAccountSecretProvidersData = Effect.fn(
	'account-secret-providers-data.loadAccountSecretProvidersData',
)(function* (input: {
	env: Env
	userId: OwnerId
	email: string
	approval: {
		provider?: string
		ref?: string
		packageId?: string
		packageName?: string
	}
}): Effect.fn.Return<AccountSecretProvidersLoaderData, unknown> {
	const [bindings, grants, packages, secrets] = yield* Effect.all(
		[
			legacy('account-secret-providers-data.listBoundSecretProviders', () =>
				listBoundSecretProviders({
					env: input.env,
					userId: input.userId,
				}),
			),
			legacy(
				'account-secret-providers-data.listAccountSecretProviderGrants',
				() =>
					listAccountSecretProviderGrants({
						env: input.env,
						userId: input.userId,
					}),
			),
			legacy('account-secret-providers-data.listSavedPackagesByUserId', () =>
				listSavedPackagesByUserId(input.env.APP_DB, { userId: input.userId }),
			),
			legacy('account-secret-providers-data.listSecrets', () =>
				listSecrets({
					env: input.env,
					userId: input.userId,
					scope: 'user',
					storageContext: null,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const packagesById = new Map(packages.map((row) => [row.id, row]))
	const approval = yield* loadApprovalCard({
		env: input.env,
		userId: input.userId,
		approval: input.approval,
	})
	return {
		ok: true,
		email: input.email,
		bindings: bindings.map((binding) => ({
			id: binding.credentialId,
			provider: binding.providerId,
			packageId: binding.packageId,
			kodyId: packagesById.get(binding.packageId)?.kodyId ?? binding.packageId,
			doorSecretName: binding.doorSecretName,
			config: binding.config,
			updatedAt: binding.updatedAt,
		})),
		grants: grants.map((grant) => ({
			provider: grant.providerId,
			canonicalRef: grant.canonicalRef,
			packageId: grant.packageId,
			kodyId: packagesById.get(grant.packageId)?.kodyId ?? grant.packageId,
			createdAt: grant.createdAt,
		})),
		packages: packages.map((row) => ({
			id: row.id,
			kodyId: row.kodyId,
			name: row.name,
		})),
		doorSecrets: secrets.map((secret) => ({
			id: secret.credentialId,
			name: secret.name,
		})),
		approval,
	}
})

const loadApprovalCard = Effect.fn(
	'account-secret-providers-data.loadApprovalCard',
)(function* (input: {
	env: Env
	userId: OwnerId
	approval: {
		provider?: string
		ref?: string
		packageId?: string
		packageName?: string
	}
}): Effect.fn.Return<AccountSecretProvidersLoaderData['approval'], unknown> {
	const provider = input.approval.provider?.trim() ?? ''
	const ref = input.approval.ref?.trim() ?? ''
	const packageId = input.approval.packageId?.trim() ?? ''
	if (!provider || !ref || !packageId) return null
	const canonicalRef = tryCanonicalizeProviderRef(ref) ?? ref
	return yield* Effect.gen(function* () {
		const state = yield* legacy(
			'account-secret-providers-data.inspectSecretProviderPackageGrant',
			() =>
				inspectSecretProviderPackageGrant({
					env: input.env,
					userId: input.userId,
					providerId: provider,
					ref: canonicalRef,
					packageId,
				}),
		)
		return {
			provider: state.providerId,
			canonicalRef: state.canonicalRef,
			packageId: state.savedPackage.id,
			kodyId: state.savedPackage.kodyId,
			alreadyGranted: state.alreadyGranted,
		}
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				return {
					provider,
					canonicalRef,
					packageId,
					kodyId: input.approval.packageName?.trim() || packageId,
					alreadyGranted: false,
					error:
						error instanceof SecretProviderError
							? error.message
							: 'Unable to load this provider grant.',
				}
			}),
		),
	)
})
