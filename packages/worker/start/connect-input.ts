import type { z } from 'zod'
import type {
	connectOauthSchema,
	connectSecretsSchema,
	connectWebhookSchema,
} from './connect-schemas.ts'
import { secretsInput } from './secrets-input.ts'
import { readApprovalQueryParams } from '#universal/approval-query.ts'
import {
	normalizePlacementApprovalParts,
	placementApprovalCredentialParam,
	placementApprovalParam,
} from '#universal/credential-placement-approval.ts'

function connectionLocation(search: string) {
	const params = new URLSearchParams(search)
	return {
		params,
		// Present-but-empty scope must fail validation, never select personal scope.
		orgSlug: params.has('org') ? params.get('org')!.trim() : undefined,
		search: Array.from(params.entries()),
	}
}
const orgConnectSecretsPathPattern = /^\/@([^/]+)\/-\/connect\/secrets\/?$/

/** The org in a `/@{slug}/-/connect/secrets` path, or null for any other path. */
export function connectSecretsPathOrgSlug(pathname: string) {
	const segment = orgConnectSecretsPathPattern.exec(pathname)?.[1]
	if (!segment) return null
	try {
		return decodeURIComponent(segment)
	} catch {
		return null
	}
}

/**
 * `pathOrgSlug` is the org in a `/@{slug}/-/connect/secrets` path; it wins
 * over any `org` query param a migrated link still carries.
 */
export function connectSecretsInput(
	search: string,
	pathOrgSlug?: string | null,
): z.infer<typeof connectSecretsSchema> {
	const { params, ...connection } = connectionLocation(search)
	const location = pathOrgSlug
		? { ...connection, orgSlug: pathOrgSlug }
		: connection
	const { selectedSecretId, approval } = secretsInput(
		location.orgSlug ?? '',
		search,
	)
	const placement = normalizePlacementApprovalParts(
		readApprovalQueryParams(params, [placementApprovalParam]),
	)
	const placementCredentialId =
		params.get(placementApprovalCredentialParam)?.trim() || undefined
	return {
		...location,
		selectedSecretId,
		approval,
		placement,
		placementCredentialId,
	}
}
/** {@link connectSecretsInput} for a page href, reading the org from its path. */
export function connectSecretsHrefInput(href: string) {
	const url = new URL(href, 'https://kody.local')
	return connectSecretsInput(
		url.search,
		connectSecretsPathOrgSlug(url.pathname),
	)
}
export function connectOauthInput(
	search: string,
): z.infer<typeof connectOauthSchema> {
	const { params, ...location } = connectionLocation(search)
	return {
		...location,
		provider: params.get('provider') ?? undefined,
		code: params.get('code') ?? undefined,
		error: params.get('error') ?? undefined,
		appSlug: params.get('app') ?? undefined,
		platformSlug: params.get('platform') ?? undefined,
		mode: params.get('mode') ?? undefined,
	}
}
export function connectWebhookInput(
	search: string,
): z.infer<typeof connectWebhookSchema> {
	const { params, ...location } = connectionLocation(search)
	return {
		...location,
		handle: params.get('handle')?.trim() || null,
		fingerprint: params.get('fingerprint')?.trim() || null,
	}
}
