import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import {
	credentialResource,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'

export function authorizeOauthApp(
	ctx: { env: Env; request: RequestContext },
	permission:
		| 'integration:write'
		| 'integration:delete'
		| 'integration:manage_access',
	slug: string,
	credentialId: string | null,
) {
	return authorize(
		ctx,
		permission,
		credentialId
			? credentialResource(ctx.request.org.id, { id: credentialId, name: slug })
			: missingCredentialResource(ctx.request.org.id, slug),
	)
}
