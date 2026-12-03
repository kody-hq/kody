import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { findSecretForUse } from '#mcp/secrets/service.ts'

export function findMappedWebhookSecret(input: {
	env: Env
	orgId: OwnerId
	packageId: string
	credentialId: string
}) {
	return findSecretForUse({
		env: input.env,
		userId: input.orgId,
		name: '',
		credentialId: input.credentialId,
		storageContext: {
			sessionId: null,
			appId: null,
			packageId: input.packageId,
		},
		allowSigning: true,
	})
}
