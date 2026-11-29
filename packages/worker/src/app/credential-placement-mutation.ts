import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { readNonEmptyTrimmedString } from '#app/request-body.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import {
	credentialFillPlacementSchema,
	credentialInjectSchema,
	defaultCredentialInject,
	readCredentialFields,
	updateCredentialFields,
} from '#worker/credentials/credential-fields.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	getOrgCredential,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { recordOwnerFillPlacementOptIn } from '#worker/credentials/fill-placement-opt-ins.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { CredentialFillPlacementView } from '#universal/credential-fill-placement.ts'

export type SetCredentialPlacementResponse = {
	ok: true
	placement: CredentialFillPlacementView | null
	changed: boolean
}

/** Approves a typed request profile on a Key, or restores its default inject. */
export const setCredentialRequestProfile = Effect.fn(
	'credential-placement-mutation.setCredentialRequestProfile',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	credentialId: string
	profile: string | null
}) {
	const { request } = input.user
	if (request.membership?.role !== 'owner')
		return operationResult(
			{ ok: false, error: 'Only the owner can approve a request profile.' },
			403,
		)
	let inject = defaultCredentialInject
	const { profile } = input
	if (profile !== null) {
		let raw: unknown
		{
			const attempt = yield* Effect.exit(
				Effect.sync(() => {
					return JSON.parse(profile)
				}),
			)
			if (Exit.isFailure(attempt)) {
				return operationResult(
					{ ok: false, error: 'Enter a valid JSON request profile.' },
					400,
				)
			} else {
				raw = attempt.value
			}
		}
		const parsed = credentialInjectSchema.safeParse(raw)
		if (
			!parsed.success ||
			!['body', 'path', 'composition'].includes(parsed.data.kind)
		)
			return operationResult(
				{
					ok: false,
					error: 'Enter a valid body, path, or composition profile.',
				},
				400,
			)
		inject = parsed.data
	}
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	return yield* Effect.gen(function* () {
		const credential = yield* legacy(
			'credential-placement-mutation.getOrgCredential',
			() => getOrgCredential(input.env.APP_DB, orgId, input.credentialId),
		)
		if (!credential?.live || credential.kind !== 'secret')
			return operationResult(
				{ ok: false, error: 'Select a Key in this organization.' },
				404,
			)
		yield* legacy('credential-placement-mutation.authorize', () =>
			authorize(
				{ env: input.env, request },
				'secret:write',
				credentialResource(request.org.id, credential),
			),
		)
		if (input.profile === null) {
			const before = yield* legacy(
				'credential-placement-mutation.readCredentialFields',
				() =>
					readCredentialFields({
						db: input.env.APP_DB,
						credential,
					}),
			)
			if (!['body', 'path', 'composition'].includes(before.inject.kind))
				return operationResult(
					{ ok: false, error: 'This Key has no approved request profile.' },
					400,
				)
		}
		yield* legacy('credential-placement-mutation.updateCredentialFields', () =>
			updateCredentialFields({
				db: input.env.APP_DB,
				orgId,
				credentialId: input.credentialId,
				update: { inject },
				audit: orgAuditWriterFromRequest(input.env, request),
			}),
		)
		return operationResult({ ok: true })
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

export const setCredentialPlacement = Effect.fn(
	'credential-placement-mutation.setCredentialPlacement',
)(function* (input: { env: Env; user: AuthenticatedAppUser; body: object }) {
	const credentialId = readNonEmptyTrimmedString(input.body, 'credentialId')
	if (!credentialId) {
		return operationResult(
			{ ok: false, error: 'Credential id is required.' },
			400,
		)
	}
	const raw = (input.body as Record<string, unknown>)['placement']
	const parsed =
		raw === null
			? { success: true as const, data: null }
			: credentialFillPlacementSchema.safeParse(raw)
	if (!parsed.success) {
		return operationResult(
			{
				ok: false,
				error:
					parsed.error.issues[0]?.message ??
					'Placement must allow at least one request part.',
			},
			400,
		)
	}
	const request = input.user.request
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	return yield* Effect.gen(function* () {
		const credential = yield* legacy(
			'credential-placement-mutation.getOrgCredential',
			() => getOrgCredential(input.env.APP_DB, orgId, credentialId),
		)
		if (!credential?.live) {
			yield* legacy('credential-placement-mutation.authorize', () =>
				authorize(
					{ env: input.env, request },
					'secret:write',
					missingCredentialResource(request.org.id, credentialId),
				),
			)
			return operationResult(
				{ ok: false, error: 'No credential with that id in this org.' },
				404,
			)
		}
		if (credential.kind === 'mcp-server') {
			return operationResult(
				{
					ok: false,
					error: 'MCP servers have no placeholder fill placement.',
				},
				400,
			)
		}
		yield* legacy('credential-placement-mutation.authorize', () =>
			authorize(
				{ env: input.env, request },
				`${credentialPermissionFamily(credential.kind)}:write`,
				credentialResource(request.org.id, credential),
			),
		)
		const before = yield* legacy(
			'credential-placement-mutation.readCredentialFields',
			() =>
				readCredentialFields({
					db: input.env.APP_DB,
					credential,
				}),
		)
		const unchanged =
			JSON.stringify(before.placement) === JSON.stringify(parsed.data)
		if (unchanged) {
			// Saving on the website is the owner's opt-in, even when a package
			// or code already set the same placement.
			yield* legacy(
				'credential-placement-mutation.recordOwnerFillPlacementOptIn',
				() =>
					recordOwnerFillPlacementOptIn({
						db: input.env.APP_DB,
						credentialId: credential.id,
						placement: before.placement,
					}),
			)
			return operationResult({
				ok: true,
				placement: before.placement,
				changed: false,
			} satisfies SetCredentialPlacementResponse)
		}
		const updated = yield* legacy(
			'credential-placement-mutation.updateCredentialFields',
			() =>
				updateCredentialFields({
					db: input.env.APP_DB,
					orgId,
					credentialId: credential.id,
					update: { placement: parsed.data },
					audit: orgAuditWriterFromRequest(input.env, request),
					ownerOptIn: true,
				}),
		)
		return operationResult({
			ok: true,
			placement: updated.placement,
			changed: true,
		} satisfies SetCredentialPlacementResponse)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AuthorizationError) {
					return operationResult({ ok: false, error: error.message }, 403)
				}
				if (error instanceof McpCallerError) {
					return operationResult({ ok: false, error: error.message }, 400)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
