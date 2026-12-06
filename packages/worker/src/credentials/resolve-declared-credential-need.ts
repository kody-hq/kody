import {
	resolveNeedCandidates,
	type UsableCredential,
} from './credential-candidates.ts'
import { resolveStoredMapping } from './credential-mappings.ts'
import { mappedCredentialFitsNeed } from './credential-need-fit.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'

export type CredentialNeedMappingLayers = Partial<
	Record<'trigger' | 'mine' | 'org', ReadonlyArray<string> | null>
>

export function resolveDeclaredCredentialNeed(
	need: SavedCredentialNeed,
	usable: ReadonlyArray<UsableCredential>,
	mappings: CredentialNeedMappingLayers,
) {
	const stored = resolveStoredMapping({
		trigger: mappings.trigger ?? null,
		mine: mappings.mine ?? null,
		org: need.supplier === 'executor' ? null : (mappings.org ?? null),
		usable,
		accepts: (credential) => mappedCredentialFitsNeed(credential, need),
	})
	if (stored) return { mapping: stored } as const
	const candidates =
		need.supplier === 'publisher'
			? usable.filter((credential) => credential.scope === 'org')
			: usable
	return {
		mapping: null,
		auto: resolveNeedCandidates(need, candidates),
		usable: candidates,
	} as const
}
