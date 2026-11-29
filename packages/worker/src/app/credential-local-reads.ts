import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
/**
 * Website views and settings for local credential reads (ADR 0097).
 */
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import {
	credentialResource,
	getOrgCredential,
	missingCredentialResource,
	type OrgCredential,
} from '#worker/credentials/credential-ids.ts'
import {
	listLocalReadEvents,
	readLocalReadSetting,
	setLocalReadEnabled,
	type LocalReadEvent,
	type LocalReadRefusalReason,
} from '#worker/credentials/local-read-store.ts'
import {
	orgAuditWriterFromRequest,
	recordOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type {
	CredentialLocalReadView,
	CredentialLocalReadsView,
} from '#universal/credentials-list.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	connectionLocalReads,
	credentialKindLocalReads,
	packageSecretLocalReads,
	sessionSecretLocalReads,
	type LocalReadsIneligibility,
} from '#universal/credential-local-reads-eligibility.ts'

const refusalLabels: Record<LocalReadRefusalReason, string> = {
	not_found: 'Secret not found',
	no_access: 'No access to this secret',
	local_reads_off: 'Local reads were off',
	token_scope: 'The CLI token could not read secrets locally',
	profile_grant: 'The profile was not allowed to read it locally',
	unsupported_secret: 'Package secrets cannot be read locally',
	rate_limited: 'Too many reads in a minute',
	provider_failed: 'The secret provider could not be reached',
	other_secret_refused: 'Another secret in the same command was refused',
}

function toReadView(event: LocalReadEvent): CredentialLocalReadView {
	return {
		id: event.id,
		createdAt: event.createdAt,
		who: event.actorUsername,
		device:
			event.tokenName === 'kody-cli'
				? 'Kody CLI (unnamed device)'
				: event.tokenName,
		profile: event.profileName,
		command: event.command,
		ip: event.ip,
		allowed: event.outcome === 'allowed',
		refusal: event.refusalReason ? refusalLabels[event.refusalReason] : null,
	}
}

/**
 * Null when an account or org Key, or a vault, can be read locally. A
 * package's own Key, a session Key, and a connection cannot, and say why.
 */
const localReadsIneligibility = Effect.fn(
	'credential-local-reads.localReadsIneligibility',
)(function* (input: {
	db: D1Database
	orgId: string
	orgSlug: string | null
	credential: OrgCredential
}): Effect.fn.Return<LocalReadsIneligibility | null, unknown> {
	const { credential } = input
	switch (credential.kind) {
		case 'vault':
			return null
		case 'integration':
		case 'mcp-server':
			return connectionLocalReads(credential.name)
		case 'secret':
			break
		default: {
			const exhaustive: never = credential.kind
			return exhaustive
		}
	}
	const bucket = yield* d1('credential-local-reads.first', () =>
		input.db
			.prepare(
				`SELECT e.kind AS kind, b.scope AS scope, b.binding_key AS binding_key
			 FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE e.id = ? AND e.deleted_at IS NULL AND b.deleted_at IS NULL`,
			)
			.bind(credential.id)
			.first<{ kind: string; scope: string; binding_key: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!bucket) return null
	if (
		bucket.kind === 'url' ||
		bucket.kind === 'login' ||
		bucket.kind === 'signing'
	) {
		return credentialKindLocalReads(credential.name, bucket.kind)
	}
	if (bucket.scope === 'user') return null
	if (bucket.scope !== 'package')
		return sessionSecretLocalReads(credential.name)
	const owner = yield* legacy(
		'credential-local-reads.getSavedPackageById',
		() =>
			getSavedPackageById(input.db, {
				userId: input.orgId,
				packageId: bucket.binding_key,
			}),
	)
	return packageSecretLocalReads({
		orgSlug: input.orgSlug,
		name: credential.name,
		packageId: bucket.binding_key,
		packageLabel: owner?.kodyId ?? bucket.binding_key,
	})
})

const canWrite = Effect.fn('credential-local-reads.canWrite')(function* (
	env: Env,
	request: RequestContext,
	credential: OrgCredential,
) {
	if (request.credential.kind !== 'session') return false
	return yield* Effect.gen(function* () {
		yield* legacy('credential-local-reads.authorize', () =>
			authorize(
				{ env, request },
				'secret:write',
				credentialResource(request.org.id, credential),
			),
		)
		return true
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AuthorizationError) return false
				return yield* Effect.fail(error)
			}),
		),
	)
})

/**
 * Local reads for one credential on this org's Credentials page. A personal
 * credential seen from a team org links to the owner's own page to change it.
 */
export const loadCredentialLocalReadsView = Effect.fn(
	'credential-local-reads.loadCredentialLocalReadsView',
)(function* (input: {
	env: Env
	request: RequestContext
	credentialId: string
	/** Set when the credential is the viewer's own, shown from a team org. */
	personalOrgSlug?: string | null
}): Effect.fn.Return<CredentialLocalReadsView | null, unknown> {
	const { env, request } = input
	const setting = yield* legacy(
		'credential-local-reads.readLocalReadSetting',
		() => readLocalReadSetting(env.APP_DB, input.credentialId),
	)
	const own = input.personalOrgSlug !== undefined
	if (own) {
		return {
			credentialId: input.credentialId,
			enabled: setting?.enabled ?? false,
			canChange: false,
			manageHref: input.personalOrgSlug
				? orgResourcePath(
						input.personalOrgSlug,
						'credentials',
						encodeURIComponent(input.credentialId),
					)
				: null,
			lastReadAt: setting?.lastReadAt ?? null,
			reads: (yield* legacy('credential-local-reads.listLocalReadEvents', () =>
				listLocalReadEvents({
					db: env.APP_DB,
					credentialId: input.credentialId,
				}),
			)).map(toReadView),
		}
	}
	const credential = yield* legacy(
		'credential-local-reads.getOrgCredential',
		() => getOrgCredential(env.APP_DB, request.org.id, input.credentialId),
	)
	if (!credential?.live) return null
	if (
		yield* localReadsIneligibility({
			db: env.APP_DB,
			orgId: request.org.id,
			orgSlug: request.org.slug,
			credential,
		})
	) {
		return null
	}
	const writer = yield* canWrite(env, request, credential)
	return {
		credentialId: credential.id,
		enabled: setting?.enabled ?? false,
		canChange: writer,
		manageHref: null,
		lastReadAt: setting?.lastReadAt ?? null,
		reads: writer
			? (yield* legacy('credential-local-reads.listLocalReadEvents', () =>
					listLocalReadEvents({
						db: env.APP_DB,
						credentialId: credential.id,
					}),
				)).map(toReadView)
			: null,
	}
})

export type LocalReadsApproval =
	| {
			ok: true
			credentialId: string
			name: string
			vault: boolean
			enabled: boolean
			canChange: boolean
			detailHref: string
	  }
	| {
			ok: false
			message: string
			/** Set when the secret exists but cannot be read locally. */
			name: string | null
			fix: LocalReadsIneligibility['fix']
			detailHref: string | null
	  }

/** The one-step page: what it would turn on. Loading it never changes anything. */
export const loadLocalReadsApproval = Effect.fn(
	'credential-local-reads.loadLocalReadsApproval',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	orgSlug: string
	credentialId: string
}): Effect.fn.Return<LocalReadsApproval, unknown> {
	const request = input.user.request
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	const credential = yield* legacy(
		'credential-local-reads.getOrgCredential',
		() => getOrgCredential(input.env.APP_DB, orgId, input.credentialId),
	)
	const missing = {
		ok: false as const,
		message:
			'Kody could not find that secret here. It may have been deleted, or it belongs to a different account or org.',
		name: null,
		fix: null,
		detailHref: null,
	}
	if (!credential?.live) return missing
	const attempt2 = yield* Effect.gen(function* () {
		yield* legacy('credential-local-reads.authorize', () =>
			authorize(
				{ env: input.env, request },
				'secret:use',
				credentialResource(request.org.id, credential),
			),
		)

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AuthorizationError)
					return { kind: 'return', value: missing } as const
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt2.kind === 'return') return attempt2.value

	const detailHref = orgResourcePath(
		input.orgSlug,
		'credentials',
		encodeURIComponent(credential.id),
	)
	const ineligible = yield* localReadsIneligibility({
		db: input.env.APP_DB,
		orgId,
		orgSlug: input.orgSlug,
		credential,
	})
	if (ineligible) {
		return {
			ok: false,
			message: ineligible.reason,
			name: credential.name,
			fix: ineligible.fix,
			detailHref,
		}
	}
	const setting = yield* legacy(
		'credential-local-reads.readLocalReadSetting',
		() => readLocalReadSetting(input.env.APP_DB, credential.id),
	)
	return {
		ok: true,
		credentialId: credential.id,
		name: credential.name,
		vault: credential.kind === 'vault',
		enabled: setting?.enabled ?? false,
		canChange: yield* canWrite(input.env, request, credential),
		detailHref,
	}
})

export type SetCredentialLocalReadsResponse = { ok: true; enabled: boolean }

/** Turns local reads on or off. A website session with write access only. */
export const setCredentialLocalReads = Effect.fn(
	'credential-local-reads.setCredentialLocalReads',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	credentialId: string
	enabled: boolean
}) {
	const request = input.user.request
	const { actor } = request
	if (request.credential.kind !== 'session' || !actor) {
		return operationResult(
			{
				ok: false,
				error:
					'Only a person signed in on the Kody website can turn local reads on or off.',
			},
			403,
		)
	}
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	return yield* Effect.gen(function* () {
		const credential = yield* legacy(
			'credential-local-reads.getOrgCredential',
			() => getOrgCredential(input.env.APP_DB, orgId, input.credentialId),
		)
		if (!credential?.live) {
			yield* legacy('credential-local-reads.authorize', () =>
				authorize(
					{ env: input.env, request },
					'secret:write',
					missingCredentialResource(request.org.id, input.credentialId),
				),
			)
			return operationResult(
				{ ok: false, error: 'Kody could not find that secret here.' },
				404,
			)
		}
		yield* legacy('credential-local-reads.authorize', () =>
			authorize(
				{ env: input.env, request },
				'secret:write',
				credentialResource(request.org.id, credential),
			),
		)
		const ineligible = yield* localReadsIneligibility({
			db: input.env.APP_DB,
			orgId,
			orgSlug: request.org.slug,
			credential,
		})
		if (ineligible) {
			return operationResult({ ok: false, error: ineligible.reason }, 400)
		}
		yield* legacy('credential-local-reads.setLocalReadEnabled', () =>
			setLocalReadEnabled({
				db: input.env.APP_DB,
				credentialId: credential.id,
				orgId,
				enabled: input.enabled,
				userId: actor.userId,
			}),
		)
		yield* legacy('credential-local-reads.recordOrgAuditEvent', () =>
			recordOrgAuditEvent(orgAuditWriterFromRequest(input.env, request), {
				orgId,
				action: input.enabled
					? 'credential.local_reads_enabled'
					: 'credential.local_reads_disabled',
				resourceType: 'credential',
				resourceId: credential.id,
				details: { name: credential.name, kind: credential.kind },
			}),
		)
		return operationResult({
			ok: true,
			enabled: input.enabled,
		} satisfies SetCredentialLocalReadsResponse)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AuthorizationError) {
					return operationResult({ ok: false, error: error.message }, 403)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
