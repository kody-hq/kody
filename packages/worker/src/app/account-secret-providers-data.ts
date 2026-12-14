import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listSecrets } from '#worker/secrets/service.ts'
import {
	inspectSecretProviderPackageGrant,
	listAccountSecretProviderGrants,
	listBoundSecretProviders,
} from '#worker/secrets/secret-providers/service.ts'
import { tryCanonicalizeProviderRef } from '#worker/secrets/secret-providers/canonicalize.ts'
import { SecretProviderError } from '#worker/secrets/secret-providers/errors.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { AccountSecretProvidersLoaderData } from '#universal/loader-data.ts'

export async function loadAccountSecretProvidersData(input: {
	env: Env
	userId: OwnerId
	email: string
	includeBindingOptions?: boolean
	approval: {
		provider?: string
		ref?: string
		packageId?: string
		packageName?: string
	}
}): Promise<AccountSecretProvidersLoaderData> {
	const [bindings, grants, allPackages, secrets, approval] = await Promise.all([
		listBoundSecretProviders({
			env: input.env,
			userId: input.userId,
		}),
		listAccountSecretProviderGrants({
			env: input.env,
			userId: input.userId,
		}),
		input.includeBindingOptions === false
			? null
			: listSavedPackagesByUserId(input.env.APP_DB, { userId: input.userId }),
		input.includeBindingOptions === false ? [] : listProviderDoorSecrets(input),
		loadApprovalCard({
			env: input.env,
			userId: input.userId,
			approval: input.approval,
		}),
	])
	const packages =
		allPackages ??
		(await listSavedPackagesByIds(input.env.APP_DB, {
			userId: input.userId,
			packageIds: [
				...bindings.map(({ packageId }) => packageId),
				...grants.map(({ packageId }) => packageId),
			],
		}))
	const packagesById = new Map(packages.map((row) => [row.id, row]))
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
		packages: (allPackages ?? []).map((row) => ({
			id: row.id,
			kodyId: row.kodyId,
			name: row.name,
		})),
		doorSecrets: secrets,
		approval,
	}
}

export async function listProviderDoorSecrets(input: {
	env: Env
	userId: OwnerId
}) {
	const secrets = await listSecrets({
		...input,
		scope: 'user',
		storageContext: null,
	})
	return secrets.map(({ credentialId: id, name }) => ({ id, name }))
}

async function loadApprovalCard(input: {
	env: Env
	userId: OwnerId
	approval: {
		provider?: string
		ref?: string
		packageId?: string
		packageName?: string
	}
}): Promise<AccountSecretProvidersLoaderData['approval']> {
	const provider = input.approval.provider?.trim() ?? ''
	const ref = input.approval.ref?.trim() ?? ''
	const packageId = input.approval.packageId?.trim() ?? ''
	if (!provider || !ref || !packageId) return null
	const canonicalRef = tryCanonicalizeProviderRef(ref) ?? ref
	try {
		const state = await inspectSecretProviderPackageGrant({
			env: input.env,
			userId: input.userId,
			providerId: provider,
			ref: canonicalRef,
			packageId,
		})
		return {
			provider: state.providerId,
			canonicalRef: state.canonicalRef,
			packageId: state.savedPackage.id,
			kodyId: state.savedPackage.kodyId,
			alreadyGranted: state.alreadyGranted,
		}
	} catch (error) {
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
	}
}
