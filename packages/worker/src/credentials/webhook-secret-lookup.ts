import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { PackageSecretAccessDeniedError } from '#worker/secrets/package-access.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { CredentialNeedUndeclaredError } from './credential-need-enforcement.ts'
import { attestedPackageStamp } from './package-stamp.ts'
import { resolveCredential } from './resolve-credential.ts'

export function resolveMappedWebhookSecret(input: {
	env: Env
	orgId: OwnerId
	packageId: string
	name?: string
	credentialId: string
	actor?: RequestContext
	access?: 'presence'
}) {
	return resolveCredential({
		env: input.env,
		orgId: input.orgId,
		actor: input.actor ?? null,
		packageStamp: attestedPackageStamp(input.packageId),
		baseUrl: getAppBaseUrl({ env: input.env }),
		credential: {
			use: 'webhook-secret',
			name: input.name ?? '',
			credentialId: input.credentialId,
			mapped: true,
			access: input.access,
		},
	})
}

export async function canResolveMappedWebhookSecret(
	input: Omit<Parameters<typeof resolveMappedWebhookSecret>[0], 'access'>,
) {
	try {
		return (await resolveMappedWebhookSecret({ ...input, access: 'presence' }))
			.found
	} catch (error) {
		if (
			error instanceof PackageSecretAccessDeniedError ||
			error instanceof CredentialNeedUndeclaredError
		)
			return false
		throw error
	}
}
