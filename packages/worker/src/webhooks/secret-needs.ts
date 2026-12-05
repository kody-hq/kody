import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { PackageSecretAccessDeniedError } from '#mcp/secrets/package-access.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	loadCredentialMappings,
	type CredentialMappingRow,
	type CredentialMappingRowTarget,
} from '#worker/credentials/credential-mappings.ts'
import { recordLegacyFill } from '#worker/credentials/legacy-fill-audit.ts'
import { attestedPackageStamp } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import {
	canResolveMappedWebhookSecret,
	resolveMappedWebhookSecret,
} from '#worker/credentials/webhook-secret-lookup.ts'
import { listEnablementsForInstance } from '#worker/enablements/repo.ts'
import type { WebhookLegacyHmacPin } from './types.ts'

export type WebhookSecretNeedEndpoint = {
	id: string
	userId: OwnerId
	packageId: string
	hmacSecretName?: string | null
	hmacCredentialId?: string | null
	legacyHmacPin?: WebhookLegacyHmacPin | null
}

type WebhookSecretReference = {
	source: 'verification' | 'prove'
	key: string
}

export class WebhookSecretNeedUnmappedError extends McpCallerError {
	constructor(key: string) {
		super(`verification_secret_unmapped:${key}`)
	}
}

export function selectWebhookSecretNeedMapping(
	rows: ReadonlyArray<CredentialMappingRow>,
	key: string,
	enablementId: string | null,
) {
	return (
		rows.find(
			(row) =>
				row.needKey === key &&
				row.target.target === 'enablement' &&
				row.target.enablementId === enablementId,
		) ??
		rows.find((row) => row.needKey === key && row.target.target === 'org') ??
		null
	)
}

export function webhookSecretMappingCredentialId(
	row: CredentialMappingRow | null,
) {
	return row && !row.invalidIds && row.credentialIds.length === 1
		? row.credentialIds[0] || null
		: null
}

export async function loadWebhookSecretNeedMapping(input: {
	env: Env
	endpoint: WebhookSecretNeedEndpoint
	key: string
}) {
	const { env, endpoint, key } = input
	const [enablement] = await listEnablementsForInstance({
		db: env.APP_DB,
		orgId: endpoint.userId,
		triggerKind: 'webhook',
		instanceId: endpoint.id,
	})
	const rows = await loadCredentialMappings({
		db: env.APP_DB,
		orgId: endpoint.userId,
		packageId: endpoint.packageId,
		personId: null,
		enablementIds: enablement ? [enablement.id] : [],
		needKey: key,
		includeInvalid: true,
	})
	const target: CredentialMappingRowTarget = enablement
		? {
				target: 'enablement',
				enablementId: enablement.id,
				personId: enablement.enablerUserId,
			}
		: { target: 'org' }
	return {
		target,
		enablement,
		row: selectWebhookSecretNeedMapping(rows, key, enablement?.id ?? null),
	}
}

type SecretLookup = {
	env: Env
	endpoint: WebhookSecretNeedEndpoint
	ref: WebhookSecretReference
	actor?: RequestContext
}

function lookupWebhookSecret(
	input: SecretLookup,
	options: { credentialId?: string; access?: 'presence' },
) {
	const { env, endpoint, ref } = input
	return resolveCredential({
		env,
		orgId: endpoint.userId,
		actor: input.actor ?? null,
		packageStamp: attestedPackageStamp(endpoint.packageId),
		baseUrl: getAppBaseUrl({ env }),
		credential: { use: 'webhook-secret', name: ref.key, ...options },
	})
}

export function lookupLegacyWebhookSecret(
	input: SecretLookup,
	access?: 'presence',
) {
	const { endpoint, ref } = input
	const pin = endpoint.legacyHmacPin ?? {
		name: endpoint.hmacSecretName,
		credentialId: endpoint.hmacCredentialId,
	}
	const credentialId =
		ref.source === 'verification' && pin.name === ref.key
			? (pin.credentialId ?? undefined)
			: undefined
	return lookupWebhookSecret(input, { credentialId, access })
}

async function resolveWebhookSecretNameFallback(
	input: SecretLookup & { waitUntil?: (promise: Promise<unknown>) => void },
) {
	const { env, endpoint } = input
	console.warn('webhook-secret-name-fallback', { endpointId: endpoint.id })
	let result: 'success' | 'failure' | 'denied' = 'failure'
	try {
		const resolved = await lookupLegacyWebhookSecret(input)
		if (resolved.found) result = 'success'
		return resolved
	} catch (error) {
		if (error instanceof PackageSecretAccessDeniedError) result = 'denied'
		if (input.ref.source === 'verification' && !input.actor) return null
		if (error instanceof PackageSecretAccessDeniedError && !input.actor)
			return null
		throw error
	} finally {
		recordLegacyFill({
			env,
			orgId: endpoint.userId,
			request: null,
			packageStamp: null,
			packageApp: false,
			sites: [{ part: 'webhook-signing' }],
			surface: 'webhook',
			mode: 'name',
			result,
			waitUntil: input.waitUntil,
		})
	}
}

export async function resolveWebhookSecretNeed(
	input: SecretLookup & { waitUntil?: (promise: Promise<unknown>) => void },
) {
	const { row } = await loadWebhookSecretNeedMapping({
		...input,
		key: input.ref.key,
	})
	if (!row) {
		return {
			source: 'legacy' as const,
			secret: await resolveWebhookSecretNameFallback(input),
		}
	}
	const credentialId = webhookSecretMappingCredentialId(row)
	if (!credentialId) {
		throw new WebhookSecretNeedUnmappedError(input.ref.key)
	}
	const secret = await resolveMappedWebhookSecret({
		env: input.env,
		orgId: input.endpoint.userId,
		packageId: input.endpoint.packageId,
		name: input.ref.key,
		actor: input.actor,
		credentialId,
	}).catch((error: unknown) => {
		if (error instanceof PackageSecretAccessDeniedError) return null
		throw error
	})
	if (!secret?.found || !secret.value)
		throw new WebhookSecretNeedUnmappedError(input.ref.key)
	return { source: 'mapped' as const, secret }
}

export async function isWebhookSecretNeedMapped(input: SecretLookup) {
	const { row } = await loadWebhookSecretNeedMapping({
		...input,
		key: input.ref.key,
	})
	const credentialId = webhookSecretMappingCredentialId(row)
	if (!credentialId) return false
	return canResolveMappedWebhookSecret({
		env: input.env,
		orgId: input.endpoint.userId,
		packageId: input.endpoint.packageId,
		name: input.ref.key,
		credentialId,
	})
}
