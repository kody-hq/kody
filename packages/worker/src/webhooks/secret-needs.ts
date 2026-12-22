import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { PackageSecretAccessDeniedError } from '#worker/secrets/package-access.ts'
import {
	loadCredentialMappings,
	type CredentialMappingRow,
} from '#worker/credentials/credential-mappings.ts'
import {
	canResolveMappedWebhookSecret,
	resolveMappedWebhookSecret,
} from '#worker/credentials/webhook-secret-lookup.ts'
import { listEnablementsForInstance } from '#worker/enablements/repo.ts'

export type WebhookSecretNeedEndpoint = {
	id: string
	userId: OwnerId
	packageId: string
}

export class WebhookSecretNeedUnmappedError extends McpCallerError {
	constructor(key: string) {
		super(`verification_secret_unmapped:${key}`)
	}
}

/** An endpoint mapping takes precedence even when it explicitly selects no Key. */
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
	return row &&
		!row.invalidIds &&
		row.grandfatheredJson === undefined &&
		row.credentialIds.length === 1
		? row.credentialIds[0] || null
		: null
}

async function loadWebhookSecretNeedMapping(input: {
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
	return selectWebhookSecretNeedMapping(rows, key, enablement?.id ?? null)
}

type SecretLookup = {
	env: Env
	endpoint: WebhookSecretNeedEndpoint
	key: string
}

/** Resolve only the selected credential ID; the need key is not a name fallback. */
export async function resolveWebhookSecretNeed(
	input: SecretLookup & { actor?: RequestContext },
) {
	const row = await loadWebhookSecretNeedMapping(input)
	const credentialId = webhookSecretMappingCredentialId(row)
	if (!credentialId) {
		throw new WebhookSecretNeedUnmappedError(input.key)
	}
	const secret = await resolveMappedWebhookSecret({
		env: input.env,
		orgId: input.endpoint.userId,
		packageId: input.endpoint.packageId,
		name: input.key,
		actor: input.actor,
		credentialId,
	}).catch((error: unknown) => {
		if (error instanceof PackageSecretAccessDeniedError) return null
		throw error
	})
	if (!secret?.found || !secret.value)
		throw new WebhookSecretNeedUnmappedError(input.key)
	return { value: secret.value, credentialId }
}

export async function isWebhookSecretNeedMapped(input: SecretLookup) {
	const row = await loadWebhookSecretNeedMapping(input)
	const credentialId = webhookSecretMappingCredentialId(row)
	if (!credentialId) return false
	return canResolveMappedWebhookSecret({
		env: input.env,
		orgId: input.endpoint.userId,
		packageId: input.endpoint.packageId,
		name: input.key,
		credentialId,
	})
}
