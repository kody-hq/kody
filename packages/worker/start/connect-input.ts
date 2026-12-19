import { z } from 'zod'
import { secretsInput } from './secrets-input.ts'
import { readApprovalQueryParams } from '#universal/approval-query.ts'
import {
	normalizePlacementApprovalParts,
	placementApprovalCredentialParam,
	placementApprovalParam,
	placementApprovalParts,
} from '#universal/credential-placement-approval.ts'

const locationFields = {
	orgSlug: z
		.string()
		.regex(/^[a-zA-Z0-9_-]+$/)
		.optional(),
	// Lossless navigation state only. Authorization and reads use the explicit fields.
	search: z.array(z.tuple([z.string(), z.string()])),
}
export const connectSecretsSchema = z.object({
	...locationFields,
	selectedSecretId: z.string().nullable(),
	approval: z.object({
		hosts: z.array(z.string()),
		names: z.array(z.string()),
		packageId: z.string().optional(),
		scope: z.enum(['user', 'session', 'package']),
		storagePackageId: z.string().optional(),
		sessionId: z.string().optional(),
	}),
	/** Owner-approval request to allow these fill placement parts. */
	placement: z.array(z.enum(placementApprovalParts)).default([]),
	/** Pins the placement request to exactly this credential. */
	placementCredentialId: z.string().min(1).max(200).optional(),
})
export const connectOauthSchema = z.object({
	...locationFields,
	provider: z.string().optional(),
	code: z.string().optional(),
	error: z.string().optional(),
	appSlug: z.string().optional(),
	platformSlug: z.string().optional(),
	/** `personal`: connect your own account through the org's `app`. */
	mode: z.string().optional(),
})
export const connectWebhookSchema = z.object({
	...locationFields,
	handle: z.string().nullable(),
	fingerprint: z.string().nullable(),
})
/** Allow/Reject re-binds the page's org; absent means the personal org. */
export const connectWebhookDecisionSchema = z.object({
	orgSlug: locationFields.orgSlug,
	handle: z.string().trim().min(1),
	fingerprint: z.string().trim().min(1),
})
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
