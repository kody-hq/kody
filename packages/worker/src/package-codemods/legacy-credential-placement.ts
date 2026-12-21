import { findCredentialById } from '#worker/credentials/credential-candidates.ts'
import {
	credentialInjectSchema,
	readCredentialInject,
} from '#worker/credentials/credential-fields.ts'
import { loadAllCredentialMappingsForPackage } from '#worker/credentials/credential-mappings.ts'
import { credentialHostsAllow } from '#worker/credentials/credential-request.ts'
import {
	fillPlacementAllows,
	fillSiteFromCredentialInject,
	readCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import { resolveEffectiveFillPlacement } from '#worker/credentials/fill-placement-enforcement.ts'
import type { LegacyCredentialPlacementCheck } from './types.ts'

export function createLegacyCredentialPlacementCheck(input: {
	db: D1Database
	orgId: string
	packageId: string
}): LegacyCredentialPlacementCheck {
	const { db, orgId, packageId } = input
	let mappingRows:
		| ReturnType<typeof loadAllCredentialMappingsForPackage>
		| undefined
	const loadKeyPlacement = (id: string) =>
		db
			.prepare(
				'SELECT inject_json, placement_json FROM secret_entries WHERE id = ?',
			)
			.bind(id)
			.first<{ inject_json: string; placement_json: string | null }>()
	const keys = new Map<string, ReturnType<typeof loadKeyPlacement>>()
	const credentials = new Map<string, ReturnType<typeof findCredentialById>>()
	const loadCredential = (id: string) => {
		let credential = credentials.get(id)
		if (!credential) {
			credential = findCredentialById({
				db,
				ownerId: orgId,
				id,
				scope: 'org',
				packageId,
			})
			credentials.set(id, credential)
		}
		return credential
	}
	return async ({ mappings, approval }) => {
		const rows = await (mappingRows ??= loadAllCredentialMappingsForPackage({
			...input,
			includeInvalid: true,
		}))
		const idsByNeed = new Map<string, Set<string>>()
		for (const { key, supplier } of mappings) {
			const entries = rows.filter((row) => row.needKey === key)
			if (
				supplier === 'executor' ||
				!entries.some(
					(row) => row.target.target === 'org' && row.credentialIds.length,
				) ||
				entries.some((row) => row.invalidIds || row.credentialIds.length !== 1)
			)
				return 'unverifiable'
			idsByNeed.set(key, new Set(entries.flatMap((row) => row.credentialIds)))
		}
		const ids = [...new Set([...idsByNeed.values()].flatMap((set) => [...set]))]
		const host =
			typeof approval.host === 'string'
				? approval.host
				: typeof approval.endpoint === 'string'
					? new URL(approval.endpoint).hostname
					: typeof approval.origin === 'string'
						? new URL(approval.origin).hostname
						: null
		if (!host) return 'unverifiable'
		for (const { key, kind, provider } of mappings) {
			for (const id of idsByNeed.get(key)!) {
				const found = await loadCredential(id)
				if (!found || found.expired) return 'unverifiable'
				if (
					found.kind !== kind ||
					(found.provider && found.provider !== (provider ?? key))
				)
					return 'unverifiable'
				if (!credentialHostsAllow(found.hosts, host))
					return 'placement mismatch'
			}
		}
		if (mappings.length === 1 && mappings[0]?.kind === 'oauth') return 'match'
		if (mappings.some(({ kind }) => kind !== 'secret')) return 'unverifiable'
		let wanted = approval.inject ?? { ...approval, packageId }
		if (mappings.length === 2 && approval.composition) {
			const [username, password] = mappings.map(({ key }) =>
				idsByNeed.get(key)!,
			)
			if (username?.size !== 1 || password?.size !== 1 || ids.length !== 2)
				return 'unverifiable'
			const [usernameId] = username
			const [passwordId] = password
			wanted = {
				kind: 'composition',
				packageId,
				endpoint: approval.endpoint,
				method: approval.method,
				entryCredentialId: usernameId,
				sites: [{ kind: 'basic', usernameId, passwordId }],
			}
		}
		const expected = credentialInjectSchema.safeParse(wanted)
		if (!expected.success) return 'unverifiable'
		for (const id of ids) {
			let row = keys.get(id)
			if (!row) {
				row = loadKeyPlacement(id)
				keys.set(id, row)
			}
			const found = await row
			if (!found) return 'unverifiable'
			const inject = readCredentialInject(found.inject_json)
			if (!inject) return 'unverifiable'
			const wanted = expected.data
			const matches =
				expected.data.kind === 'header' && inject.kind === 'header'
					? expected.data.name.toLowerCase() === inject.name.toLowerCase() &&
						expected.data.format === inject.format
					: JSON.stringify(expected.data) === JSON.stringify(inject)
			if (!matches) return 'placement mismatch'
			const placement = await resolveEffectiveFillPlacement({
				db,
				credentialId: id,
				stored: readCredentialFillPlacement(found.placement_json),
			})
			const site =
				inject.kind === 'composition'
					? ({ part: 'header', name: 'Authorization' } as const)
					: fillSiteFromCredentialInject(inject)
			if (!fillPlacementAllows(placement, site)) return 'placement mismatch'
		}
		return 'match'
	}
}
