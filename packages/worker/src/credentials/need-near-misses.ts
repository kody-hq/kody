/**
 * Why credentials named exactly like an unbound need did not fill it, and
 * the one change that would. `packageGet` lists these on the need and an
 * unbound `credential(key)` names them in its error, so an owner can see the
 * near miss without comparing against needs that resolve. Name alone never
 * binds a credential: only a Key stored for the package (package scope)
 * matches by name; any other Key needs the need's provider or an explicit
 * mapping. Nothing here reads a value.
 */
import { isFetchCapableCredentialKind } from '#worker/package-registry/types.ts'
import type { UsableCredential } from './credential-candidates.ts'
import type { CredentialNeed } from './credential-needs.ts'

export type NeedNearMissReason =
	| 'no_provider'
	| 'provider_mismatch'
	| 'kind_mismatch'

export type NeedNearMiss = {
	credential: UsableCredential
	reason: NeedNearMissReason
	/** Why it did not match and the exact fix, in one or two sentences. */
	hint: string
}

function describeNeedKind(kind: CredentialNeed['kind'] | undefined) {
	return kind
		? `a ${kind} credential`
		: 'a fetch-capable credential (secret, oauth, or login)'
}

function nearMissFor(
	need: Pick<CredentialNeed, 'key' | 'kind' | 'provider'>,
	credential: UsableCredential,
): NeedNearMiss | null {
	const label = `Credential "${credential.name}" (id ${credential.id})`
	const setProvider = `credentialUpdate { credential_id: "${credential.id}", provider: "${need.provider}" }`
	const kindFits = need.kind
		? credential.kind === need.kind
		: isFetchCapableCredentialKind(credential.kind)
	if (!kindFits) {
		return {
			credential,
			reason: 'kind_mismatch',
			hint: `${label} is named like this need but is a ${credential.kind} credential, and this need takes ${describeNeedKind(need.kind)}. Store ${describeNeedKind(need.kind)} for provider "${need.provider}" to fill it.`,
		}
	}
	if (credential.provider === null) {
		return {
			credential,
			reason: 'no_provider',
			hint: `${label} is named like this need but has no provider, and only a Key stored for this package (package scope) matches a need by name. Set its provider with ${setProvider}, or map it to this need with credentialMappingPropose (defaults: { "${need.key}": { id: "${credential.id}" } }).`,
		}
	}
	if (credential.provider !== need.provider) {
		return {
			credential,
			reason: 'provider_mismatch',
			hint: `${label} is named like this need but its provider is "${credential.provider}", and this need takes provider "${need.provider}". If it is for "${need.provider}", set its provider with ${setProvider}.`,
		}
	}
	return null
}

/**
 * Credentials in `usable` named exactly like `need.key` that do not match
 * it, each with the reason and fix. Pass the same list the need resolved
 * against, after any supplier filter.
 */
export function findNeedNearMisses(
	need: Pick<CredentialNeed, 'key' | 'kind' | 'provider'>,
	usable: ReadonlyArray<UsableCredential>,
): Array<NeedNearMiss> {
	return usable.flatMap((credential) => {
		if (credential.name !== need.key) return []
		const miss = nearMissFor(need, credential)
		return miss ? [miss] : []
	})
}
