import type { StorageContext } from '#worker/storage-context.ts'
import { routes } from '#universal/routes.ts'
import {
	classifyApprovalHosts,
	type ClassifiedApprovalHosts,
} from '#universal/approval-host-shape.ts'
import { normalizeBulkPackageSecretApprovalNames } from './package-approval-url.ts'
import type { SecretScope } from './types.ts'

const legacyConnectSecretsPath = '/connect/secrets'
export const maxBulkHostApprovalHosts = 20

export function classifyBulkApprovalHosts(
	hosts: Array<string>,
): ClassifiedApprovalHosts {
	return classifyApprovalHosts(hosts, { limit: maxBulkHostApprovalHosts })
}

function normalizeBulkHostApprovalHosts(hosts: Array<string>) {
	return classifyBulkApprovalHosts(hosts).valid
}

/**
 * Every host or placement approval link starts here so its path names the org
 * that owns the credential: `/@{slug}/-/connect/secrets`. Without an org it
 * falls back to `/connect/secrets`, which finds the owning org or asks.
 */
export function buildConnectSecretsUrl(input: {
	baseUrl: string
	orgSlug: string | null
}) {
	const orgSlug = input.orgSlug?.trim()
	return new URL(
		orgSlug
			? routes.orgConnectSecrets.href({ orgSlug })
			: legacyConnectSecretsPath,
		input.baseUrl,
	)
}

export function buildSecretHostApprovalUrl(input: {
	baseUrl: string
	orgSlug: string | null
	name: string
	scope: SecretScope
	requestedHost: string
	storageContext: StorageContext | null
}) {
	return buildSecretHostBulkApprovalUrl({
		baseUrl: input.baseUrl,
		orgSlug: input.orgSlug,
		names: [input.name],
		hosts: [input.requestedHost],
		scope: input.scope,
		storageContext: input.storageContext,
	})
}

export function buildSecretHostBulkApprovalUrl(input: {
	baseUrl: string
	orgSlug: string | null
	names: Array<string>
	hosts: Array<string>
	scope?: SecretScope
	storageContext?: StorageContext | null
}) {
	const names = normalizeBulkPackageSecretApprovalNames(input.names)
	const hosts = normalizeBulkHostApprovalHosts(input.hosts)
	if (names.length === 0) {
		throw new Error('At least one secret name is required for host approval.')
	}
	if (hosts.length === 0) {
		throw new Error('At least one host is required for host approval.')
	}
	const url = buildConnectSecretsUrl(input)
	if (names.length === 1) {
		url.searchParams.set('name', names[0] ?? '')
	} else {
		url.searchParams.set('names', names.join(','))
	}
	url.searchParams.set('hosts', hosts.join(','))
	applyHostApprovalScopeParams(url, input.scope ?? 'user', input.storageContext)
	return url.toString()
}

export function buildSecretHostBulkApprovalUrlIfNeeded(input: {
	baseUrl: string
	orgSlug: string | null
	names: Array<string>
	hosts: Array<string>
	scope?: SecretScope
	storageContext?: StorageContext | null
}) {
	const names = normalizeBulkPackageSecretApprovalNames(input.names)
	const hosts = normalizeBulkHostApprovalHosts(input.hosts)
	if (names.length < 2 && hosts.length < 2) return null
	return buildSecretHostBulkApprovalUrl({
		baseUrl: input.baseUrl,
		orgSlug: input.orgSlug,
		names,
		hosts,
		scope: input.scope,
		storageContext: input.storageContext,
	})
}

/** Adds `scope` plus the package or session id an approval link names. */
export function applyHostApprovalScopeParams(
	url: URL,
	scope: SecretScope,
	storageContext: StorageContext | null | undefined,
) {
	switch (scope) {
		case 'user':
			return
		case 'package': {
			const packageId = storageContext?.packageId
			if (!packageId) {
				throw new Error(
					'storageContext.packageId is required for package-scope host approvals.',
				)
			}
			url.searchParams.set('scope', 'package')
			url.searchParams.set('packageId', packageId)
			return
		}
		case 'session': {
			const sessionId = storageContext?.sessionId
			if (!sessionId) {
				throw new Error(
					'storageContext.sessionId is required for session-scope host approvals.',
				)
			}
			url.searchParams.set('scope', 'session')
			url.searchParams.set('sessionId', sessionId)
			return
		}
		default: {
			const _exhaustive: never = scope
			throw new Error(`Unsupported host approval scope: ${String(_exhaustive)}`)
		}
	}
}
