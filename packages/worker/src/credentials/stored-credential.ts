import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * Finding and authorizing a stored credential by id for the later kinds
 * (`url`, `login`, `signing`). A pick is an org credential of the run org, or
 * the actor's own personal credential granted to it. Lookup reads metadata
 * only; the handle's caller reads the value after `authorizeStoredCredential`.
 */
import {
	findStoredCredentialForUse,
	type StoredCredential,
} from '#mcp/secrets/service.ts'
import type { StoredCredentialKind } from '#mcp/secrets/types.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	CredentialNotFoundError,
	CredentialRequestRefusedError,
} from './credential-request.ts'
import {
	authorizeActorPersonalUse,
	authorizeActorUse,
	permissionForUse,
	type ResolverCall,
} from './credential-resolver.ts'

export type StoredCredentialLookup = {
	owner: 'org' | 'personal'
	found: StoredCredential
	readValue: () => Promise<string>
} | null

export const findStoredCredential = Effect.fn(
	'stored-credential.findStoredCredential',
)(function* (
	call: ResolverCall,
	credentialId: string,
): Effect.fn.Return<StoredCredentialLookup, unknown> {
	const { input } = call
	const org = yield* legacy('findStoredCredentialForUse', () =>
		findStoredCredentialForUse({
			env: input.env,
			ownerId: input.orgId,
			credentialId,
		}),
	)
	if (org) return { owner: 'org', ...org }
	const person = input.actor?.actor?.userId
	if (!person) return null
	const personal = yield* Effect.gen(function* () {
		const lookupInput = {
			env: input.env,
			ownerId: yield* legacy('loadPersonalOrgIdForPerson', () =>
				loadPersonalOrgIdForPerson(input.env.APP_DB, person),
			),
			credentialId,
		}
		return yield* legacy('findStoredCredentialForUse', () =>
			findStoredCredentialForUse(lookupInput),
		)
	})
	return personal ? { owner: 'personal', ...personal } : null
})

/**
 * The actor's Use on the pick, then that it is the kind the need asked for
 * and has hosts. A personal credential passes only for its owner, through a
 * live grant to the run org. A missing pick is checked like any credential
 * that was not found, so a non-holder sees a denial.
 */
export const authorizeStoredCredential = Effect.fn(
	'stored-credential.authorizeStoredCredential',
)(function* (
	call: ResolverCall,
	credentialId: string,
	lookup: StoredCredentialLookup,
	kind: StoredCredentialKind,
): Effect.fn.Return<StoredCredential, unknown> {
	if (!lookup) {
		yield* legacy('authorizeActorUse', () =>
			authorizeActorUse(call, null, credentialId),
		)
		return yield* Effect.fail(new CredentialNotFoundError())
	}
	const { found } = lookup
	call.subject.name = found.name
	switch (lookup.owner) {
		case 'org':
			yield* legacy('authorizeActorUse', () =>
				authorizeActorUse(call, found.credentialId, found.name),
			)
			break
		case 'personal':
			call.subject.credentialId = found.credentialId
			yield* legacy('authorizeActorPersonalUse', () =>
				authorizeActorPersonalUse({
					env: call.input.env,
					actor: call.input.actor,
					orgId: call.input.orgId,
					credentialId: found.credentialId,
					name: found.name,
					permission: permissionForUse(call.credential.use),
				}),
			)
			break
		default: {
			const exhaustive: never = lookup.owner
			return yield* Effect.fail(
				new Error(`Unhandled credential owner: ${String(exhaustive)}`),
			)
		}
	}
	if (found.kind !== kind)
		return yield* Effect.fail(new CredentialNotFoundError())
	if (found.allowedHosts.length === 0) {
		return yield* Effect.fail(
			new CredentialRequestRefusedError(
				'host_not_allowed',
				'This credential has no hosts, so it is not sent anywhere.',
			),
		)
	}
	return found
})
