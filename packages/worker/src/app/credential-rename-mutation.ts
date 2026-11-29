import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	getOrgCredential,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { renameOrgCredential } from '#worker/credentials/credential-rename.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'

/** Website rename of a credential by id; needs Write on it. */
export const renameCredentialFromWebsite = Effect.fn(
	'credential-rename-mutation.renameCredentialFromWebsite',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	credentialId: string
	name: string
}) {
	const { request } = input.user
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	return yield* Effect.gen(function* () {
		const credential = yield* legacy(
			'credential-rename-mutation.getOrgCredential',
			() => getOrgCredential(input.env.APP_DB, orgId, input.credentialId),
		)
		if (!credential?.live) {
			yield* legacy('credential-rename-mutation.authorize', () =>
				authorize(
					{ env: input.env, request },
					'secret:write',
					missingCredentialResource(request.org.id, input.credentialId),
				),
			)
			return operationResult(
				{ ok: false, error: 'No credential with that id in this org.' },
				404,
			)
		}
		yield* legacy('credential-rename-mutation.authorize', () =>
			authorize(
				{ env: input.env, request },
				`${credentialPermissionFamily(credential.kind)}:write`,
				credentialResource(request.org.id, credential),
			),
		)
		const renamed = yield* legacy(
			'credential-rename-mutation.renameOrgCredential',
			() =>
				renameOrgCredential({
					env: input.env,
					orgId,
					credential,
					name: input.name,
					audit: orgAuditWriterFromRequest(input.env, request),
				}),
		)
		return operationResult({
			ok: true,
			name: renamed.name,
			previousName: renamed.previousName,
			note: renamed.note,
		})
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AuthorizationError)
					return operationResult({ ok: false, error: error.message }, 403)
				if (error instanceof McpCallerError)
					return operationResult({ ok: false, error: error.message }, 400)
				return yield* Effect.fail(error)
			}),
		),
	)
})
