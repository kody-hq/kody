import {
	resolveNeedCandidates,
	type UsableCredential,
} from './credential-candidates.ts'
import { resolveStoredMapping } from './credential-mappings.ts'
import {
	grandfatheredCredentialFitsRuntimeNeed,
	mappedCredentialFitsNeed,
} from './credential-need-fit.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'

export type CredentialNeedMappingLayers = Partial<
	Record<'trigger' | 'mine' | 'org', ReadonlyArray<string> | null>
> & { grandfatheredJson?: string }

export async function isRecordedCredentialPublisher(input: {
	db: D1Database
	orgId: string
	packageId: string
	personId: string | null
}) {
	if (!input.personId) return false
	const row = await input.db
		.prepare(
			`SELECT 1 FROM package_app_authority
			 WHERE owner_id = ? AND package_id = ? AND published_by_person_id = ?`,
		)
		.bind(input.orgId, input.packageId, input.personId)
		.first()
	return row !== null
}

export function acceptsPublisherCredential(
	need: SavedCredentialNeed,
	credential: UsableCredential,
	isPublisher: boolean,
	source: 'trigger' | 'mine' | 'org' = 'org',
) {
	if (need.supplier !== 'publisher' || credential.scope === 'org') return true
	if (credential.kind === 'mcp') return false
	return source !== 'org' || isPublisher
}

export function resolveDeclaredCredentialNeed(
	need: SavedCredentialNeed,
	usable: ReadonlyArray<UsableCredential>,
	mappings: CredentialNeedMappingLayers,
	isPublisher = false,
) {
	const stored = resolveStoredMapping({
		trigger: mappings.trigger ?? null,
		mine: mappings.mine ?? null,
		org: need.supplier === 'executor' ? null : (mappings.org ?? null),
		usable,
		accepts: (credential, source) =>
			(source === 'org' && mappings.grandfatheredJson !== undefined
				? grandfatheredCredentialFitsRuntimeNeed(credential, need)
				: mappedCredentialFitsNeed(credential, need)) &&
			acceptsPublisherCredential(need, credential, isPublisher, source),
	})
	if (stored) return { mapping: stored } as const
	const candidates = usable.filter((credential) =>
		acceptsPublisherCredential(need, credential, isPublisher),
	)
	return {
		mapping: null,
		auto: resolveNeedCandidates(need, candidates),
		usable: candidates,
	} as const
}
